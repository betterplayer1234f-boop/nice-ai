import { api } from "./api";

/**
 * Reliable system clipboard write for Linux WebKitGTK (Wayland/X11) + web fallback.
 * WebKitGTK often rejects or silently drops navigator.clipboard calls on tauri:// origins.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await api.clipboardWrite(text);
    return true;
  } catch {
    /* fallback to web clipboard */
  }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fallback to execCommand */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Reliable system clipboard read for Linux WebKitGTK (Wayland/X11) + web fallback.
 */
export async function pasteText(): Promise<string> {
  try {
    return await api.clipboardRead();
  } catch {
    /* fallback to web clipboard */
  }
  try {
    if (navigator.clipboard?.readText) return await navigator.clipboard.readText();
  } catch {
    /* ignore */
  }
  return "";
}
