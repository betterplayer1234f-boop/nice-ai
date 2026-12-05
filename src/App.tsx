import { useEffect, useMemo } from "react";
import { useStore } from "./lib/store";
import { setLang } from "./lib/i18n";
import { Toasts } from "./components/ui";
import { themeVars } from "./lib/theme";
import { CodePage } from "./pages/Code";
import { CreatePage } from "./pages/Create";
import { Sidebar } from "./components/Sidebar";
import { ChatView } from "./components/Chat";
import { ArtifactPanel } from "./components/Artifact";
import { CommandPalette } from "./components/Palette";
import { DialogHost } from "./components/dialogs";
import { ModelsPage } from "./pages/Models";
import { UpdateBanner } from "./components/UpdateBanner";
import { KnowledgePage } from "./pages/Knowledge";
import { SettingsPage } from "./pages/Settings";
import { stopGeneration } from "./lib/llm";
import { stopSpeaking } from "./lib/voice";
import { copyText } from "./lib/clipboard";

export default function App() {
  const s = useStore((x) => x.settings);
  const page = useStore((x) => x.page);
  const sidebar = useStore((x) => x.sidebar);
  const artifact = useStore((x) => x.artifact);
  const kde = useStore((x) => x.kde);
  setLang(s.lang);

  const sysDark = useMemo(() => window.matchMedia("(prefers-color-scheme: dark)"), []);
  const mode = s.mode === "system" ? (kde ? (kde.dark ? "dark" : "light") : sysDark.matches ? "dark" : "light") : s.mode;
  const vars = useMemo(() => themeVars(mode, kde, s.accent, s.fontSize, s.theme), [mode, kde, s.accent, s.fontSize, s.theme]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const st = useStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        st.setPalette(!st.palette);
      } else if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        st.toggleSidebar();
      } else if (mod && e.key.toLowerCase() === "n") {
        e.preventDefault();
        st.setChatId(null);
      } else if (mod && e.key === ",") {
        e.preventDefault();
        st.setPage("settings");
      } else if (e.key === "Escape" && !st.palette) {
        if (st.chatId) stopGeneration(st.chatId);
        stopSpeaking();
      }
    };
    const onCopy = () => {
      const sel = window.getSelection()?.toString();
      if (sel) void copyText(sel);
    };
    window.addEventListener("keydown", h);
    window.addEventListener("copy", onCopy);
    return () => {
      window.removeEventListener("keydown", h);
      window.removeEventListener("copy", onCopy);
    };
  }, []);

  return (
    <div
      className={`app ${s.compact ? "compact" : ""}`}
      data-theme={s.theme}
      data-mode={mode}
      data-motion={s.motion ? "on" : "off"}
      style={vars as React.CSSProperties}
    >
      <div className="body">
        {sidebar && <Sidebar />}
        <main className="main">
          {page === "chat" && <ChatView />}
          {page === "code" && <CodePage />}
          {page === "create" && <CreatePage />}
          {page === "models" && <ModelsPage />}
          {page === "knowledge" && <KnowledgePage />}
          {page === "settings" && <SettingsPage />}
        </main>
        {artifact && <ArtifactPanel />}
      </div>
      <CommandPalette />
      <DialogHost />
      <Toasts />
      <UpdateBanner />
    </div>
  );
}
