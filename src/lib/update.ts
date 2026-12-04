// Self-update from GitHub Releases (backend: src-tauri/src/update.rs).
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { onEvent } from "./api";
import { useStore } from "./store";

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  notes: string;
  published: string;
  page: string;
  method: "deb" | "binary" | "manual";
}

interface UpdateState {
  info: UpdateInfo | null;
  phase: "idle" | "checking" | "download" | "install" | "ready" | "error";
  received: number;
  total: number;
  error: string | null;
  dismissed: string | null; // version the user said "later" to (until the next start)
  lastCheck: number;
}

export const useUpdate = create<UpdateState>(() => ({ info: null, phase: "idle", received: 0, total: 0, error: null, dismissed: null, lastCheck: 0 }));

export async function checkForUpdate(manual = false): Promise<UpdateInfo | null> {
  const st = useUpdate.getState();
  if (st.phase === "download" || st.phase === "install" || st.phase === "ready") return st.info;
  useUpdate.setState({ phase: "checking", error: null });
  try {
    const info = await invoke<UpdateInfo>("update_check");
    useUpdate.setState({ info, phase: "idle", lastCheck: Date.now(), ...(manual ? { dismissed: null } : {}) });
    return info;
  } catch (e) {
    useUpdate.setState({ phase: manual ? "error" : "idle", error: String(e), lastCheck: Date.now() });
    return null;
  }
}

export async function installUpdate() {
  useUpdate.setState({ phase: "download", received: 0, total: 0, error: null });
  const off = await onEvent<{ received: number; total: number; phase: string }>("update-progress", (e) =>
    useUpdate.setState({ received: e.payload.received, total: e.payload.total, phase: e.payload.phase === "install" ? "install" : "download" }),
  );
  try {
    await invoke<string>("update_install");
    useUpdate.setState({ phase: "ready" });
  } catch (e) {
    useUpdate.setState({ phase: "error", error: String(e) });
  } finally {
    off();
  }
}

export const restartApp = () => invoke("update_restart");

/** Check at start and every 30 minutes (Settings → Updates can turn this off). */
export function startUpdateChecks() {
  const tick = () => {
    if (useStore.getState().settings.autoUpdateCheck) checkForUpdate();
  };
  setTimeout(tick, 4000);
  setInterval(tick, 30 * 60 * 1000);
}
