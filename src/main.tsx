import { useCreate } from "./lib/create";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "@fontsource-variable/instrument-sans/wdth.css";
import "@fontsource-variable/instrument-sans/wdth-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "./styles/app.css";
import App from "./App";
import { initRuntime, useStore } from "./lib/store";
import { seedDefaults } from "./lib/db";
import { useCode } from "./lib/code";
import { startUpdateChecks } from "./lib/update";

// small debug hook (used by UI tests)
(window as unknown as { __niceai: unknown }).__niceai = { useStore, useCode, useCreate };

async function boot() {
  await seedDefaults();
  await initRuntime();
  createRoot(document.getElementById("root")!).render(<App />);
  startUpdateChecks();
  const st = useStore.getState();
  await st.refreshModels().catch(() => {});
  // Auto-load the last used model
  const s = useStore.getState().settings;
  const chat = useStore.getState().engines.chat;
  if (s.autoLoad && s.defaultModel && (!chat || chat.status === "off")) {
    const exists = useStore.getState().localModels.some((m) => m.path === s.defaultModel);
    if (exists) useStore.getState().loadModel(s.defaultModel);
  }
}

boot();
