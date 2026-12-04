import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { MessageSquare, Plus, Boxes, BookOpen, Settings, Sun, Moon, Languages, Cpu, Power, Palette as PaletteIc, PanelLeft, Code2, Zap, Aperture } from "lucide-react";
import { db } from "../lib/db";
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";

interface Item {
  id: string;
  label: string;
  hint?: string;
  icon: typeof MessageSquare;
  run: () => void;
}

export function CommandPalette() {
  const open = useStore((s) => s.palette);
  const setOpen = useStore((s) => s.setPalette);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const inp = useRef<HTMLInputElement>(null);
  const chats = useLiveQuery(() => db.chats.orderBy("updatedAt").reverse().limit(300).toArray(), []) ?? [];
  const models = useStore((s) => s.localModels);

  useEffect(() => {
    if (open) {
      setQ("");
      setIdx(0);
      setTimeout(() => inp.current?.focus(), 10);
    }
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const st = useStore.getState();
    const s = st.settings;
    const actions: Item[] = [
      { id: "new", label: t("New chat"), hint: "Ctrl N", icon: Plus, run: () => st.setChatId(null) },
      { id: "models", label: t("Go to Models"), icon: Boxes, run: () => st.setPage("models") },
      { id: "kb", label: t("Go to Knowledge"), icon: BookOpen, run: () => st.setPage("knowledge") },
      { id: "settings", label: t("Open Settings"), hint: "Ctrl ,", icon: Settings, run: () => st.setPage("settings") },
      { id: "sidebar", label: t("Toggle sidebar"), hint: "Ctrl B", icon: PanelLeft, run: () => st.toggleSidebar() },
      { id: "mode", label: s.mode === "dark" ? t("Switch to light mode") : t("Switch to dark mode"), icon: s.mode === "dark" ? Sun : Moon, run: () => st.set({ mode: s.mode === "dark" ? "light" : "dark" }) },
      { id: "theme", label: s.theme === "system" ? t("Colors: NiceAI") : t("Colors: Match KDE"), icon: PaletteIc, run: () => st.set({ theme: s.theme === "system" ? "nice" : "system" }) },
      { id: "motion", label: s.motion ? t("Turn animations off") : t("Turn animations on"), icon: Zap, run: () => st.set({ motion: !s.motion }) },
      { id: "create", label: t("Go to Create"), icon: Aperture, run: () => st.setPage("create") },
      { id: "code", label: t("Go to Code"), icon: Code2, run: () => st.setPage("code") },
      { id: "lang", label: s.lang === "de" ? "Language: English" : "Sprache: Deutsch", icon: Languages, run: () => st.set({ lang: s.lang === "de" ? "en" : "de" }) },
      { id: "unload", label: t("Unload model (free VRAM)"), icon: Power, run: () => st.unloadModel() },
      ...models
        .filter((m) => m.kind === "llm")
        .map((m) => ({ id: "load-" + m.path, label: `${t("Load")} ${m.file.replace(/\.gguf$/, "")}`, icon: Cpu, run: () => st.loadModel(m.path) })),
    ];
    const chatItems: Item[] = chats.map((c) => ({ id: c.id, label: c.title, hint: new Date(c.updatedAt).toLocaleDateString(), icon: MessageSquare, run: () => st.setChatId(c.id) }));
    const all = [...actions, ...chatItems];
    if (!q.trim()) return all.slice(0, 40);
    const ql = q.toLowerCase();
    return all.filter((i) => i.label.toLowerCase().includes(ql)).slice(0, 40);
  }, [q, chats, models, open]);

  if (!open) return null;
  const run = (i: Item) => {
    setOpen(false);
    i.run();
  };
  return (
    <div className="modal-back top" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="palette panel">
        <input
          ref={inp}
          className="palette-input"
          placeholder={t("Type a command or search chats…")}
          value={q}
          onChange={(e) => (setQ(e.target.value), setIdx(0))}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            else if (e.key === "ArrowDown") (e.preventDefault(), setIdx((i) => Math.min(items.length - 1, i + 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setIdx((i) => Math.max(0, i - 1)));
            else if (e.key === "Enter" && items[idx]) run(items[idx]);
          }}
        />
        <div className="palette-list">
          {items.map((i, n) => (
            <button key={i.id} className={n === idx ? "on" : ""} onMouseEnter={() => setIdx(n)} onClick={() => run(i)}>
              <i.icon size={15} />
              <span className="ellipsis">{i.label}</span>
              <span className="grow" />
              {i.hint && <span className="muted small">{i.hint}</span>}
            </button>
          ))}
          {!items.length && <div className="muted pad">{t("Nothing found")}</div>}
        </div>
      </div>
    </div>
  );
}
