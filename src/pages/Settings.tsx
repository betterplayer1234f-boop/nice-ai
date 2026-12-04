import { useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { open } from "@tauri-apps/plugin-dialog";
import {
  RefreshCw,
  Code2,
  Palette, Languages, MessageSquare, UserRound, Slash, HardDrive, Server, Mic, Globe, Database, Keyboard, Plus, Trash2, FolderOpen,
  Download, Upload, Pencil, Volume2, Square, Circle, Monitor,
} from "lucide-react";
import { db, uid, type Persona, type PromptTpl } from "../lib/db";
import { defaultSettings, useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { api } from "../lib/api";
import { Glide, Modal, Seg, Slider, Toggle } from "../components/ui";
import { askConfirm } from "../components/dialogs";
import { checkForUpdate, installUpdate, restartApp, useUpdate } from "../lib/update";
import { exportAll, importAll } from "../components/exporters";
import { speak, stopSpeaking } from "../lib/voice";
import { usePc } from "../lib/pc";
import { themeVars, type KdeTheme } from "../lib/theme";

const ACCENTS = ["#3daee9", "#1abc9c", "#27ae60", "#f67400", "#da4453", "#9b59b6", "#e18670", "#7f8c8d"];

const SECTIONS = [
  ["appearance", "Appearance", Palette],
  ["chat", "Chat", MessageSquare],
  ["personas", "Personas", UserRound],
  ["prompts", "Prompt shortcuts", Slash],
  ["models", "Models & storage", HardDrive],
  ["code", "Code", Code2],
  ["api", "Local API", Server],
  ["voice", "Voice", Mic],
  ["web", "Web & tools", Globe],
  ["pc", "PC access", Monitor],
  ["data", "Data", Database],
  ["keys", "Shortcuts", Keyboard],
  ["updates", "Updates", RefreshCw],
] as const;

export function SettingsPage() {
  const [sec, setSec] = useState<string>("appearance");
  return (
    <div className="page">
      <div className="page-head">
        <h2>{t("Settings")}</h2>
      </div>
      <div className="page-body settings-layout">
        <Glide as="nav" className="settings-nav">
          {SECTIONS.map(([k, label, Icon]) => (
            <button key={k} className={`nav-item ${sec === k ? "on" : ""}`} onClick={() => setSec(k)}>
              <Icon size={15} /> {t(label)}
            </button>
          ))}
        </Glide>
        <div className="settings-main" key={sec}>
          {sec === "appearance" && <Appearance />}
          {sec === "chat" && <ChatSettings />}
          {sec === "personas" && <Personas />}
          {sec === "prompts" && <Prompts />}
          {sec === "models" && <ModelSettings />}
          {sec === "code" && <CodeSettings />}
          {sec === "updates" && <UpdateSettings />}
          {sec === "api" && <ApiSettings />}
          {sec === "voice" && <VoiceSettings />}
          {sec === "web" && <WebSettings />}
          {sec === "pc" && <PcSettings />}
          {sec === "data" && <DataSettings />}
          {sec === "keys" && <Keys />}
        </div>
      </div>
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-label">
        <div>{label}</div>
        {hint && <div className="muted small">{hint}</div>}
      </div>
      <div className="set-ctrl">{children}</div>
    </div>
  );
}

/** Colors for the two small theme pictures (so each shows what it would really look like). */
function previewVars(theme: "nice" | "system", mode: "dark" | "light", kde: KdeTheme | null) {
  const v = themeVars(mode, kde, "system", 14, theme);
  return { "--tp-bg": v["--bg"], "--tp-sheet": v["--sheet"] } as React.CSSProperties;
}

function Appearance() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  const kde = useStore((x) => x.kde);
  const mode: "dark" | "light" = s.mode === "system" ? (kde ? (kde.dark ? "dark" : "light") : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : s.mode;
  return (
    <div className="panel set-card">
      <Row label={t("Colors")} hint={t("NiceAI uses its own colors and font. Match KDE takes both from your desktop.")}>
        <div className="theme-picks">
          <button className={`theme-pick ${s.theme === "nice" ? "on" : ""}`} onClick={() => set({ theme: "nice" })}>
            <span className="tp-preview" style={previewVars("nice", mode, kde)}>
              <i />
              <i />
            </span>
            NiceAI
          </button>
          <button className={`theme-pick ${s.theme === "system" ? "on" : ""}`} onClick={() => set({ theme: "system" })}>
            <span className="tp-preview" style={previewVars("system", mode, kde)}>
              <i />
              <i />
            </span>
            {t("Match KDE")}
          </button>
        </div>
      </Row>
      <Row label={t("Mode")} hint={t("System follows your KDE color scheme.")}>
        <Seg value={s.mode} options={[{ v: "system", label: t("System") }, { v: "dark", label: t("Dark") }, { v: "light", label: t("Light") }]} onChange={(mode) => set({ mode })} />
      </Row>
      <Row label={t("Accent color")}>
        <div className="accents">
          <button className={`accent-sys ${s.accent === "system" ? "on" : ""}`} onClick={() => set({ accent: "system" })}>
            {t("System")}
          </button>
          {ACCENTS.map((c) => (
            <button key={c} className={`accent-dot ${s.accent === c ? "on" : ""}`} style={{ background: c }} onClick={() => set({ accent: c })} />
          ))}
          <input type="color" value={s.accent === "system" ? "#3daee9" : s.accent} onChange={(e) => set({ accent: e.target.value })} />
        </div>
      </Row>
      <Row label={t("Language")}>
        <Seg value={s.lang} options={[{ v: "en", label: "English" }, { v: "de", label: "Deutsch" }]} onChange={(lang) => set({ lang })} />
      </Row>
      <Row label={t("Text size")}>
        <Slider label="" value={s.fontSize} min={11} max={20} step={1} onChange={(fontSize) => set({ fontSize })} />
      </Row>
      <Row label={t("Animations")} hint={t("Turn off if the app feels slow.")}>
        <Toggle value={s.motion} onChange={(motion) => set({ motion })} />
      </Row>
      <Row label={t("Compact layout")}>
        <Toggle value={s.compact} onChange={(compact) => set({ compact })} />
      </Row>
      <Row label={t("Show live stats in sidebar")}>
        <Toggle value={s.showStats} onChange={(showStats) => set({ showStats })} />
      </Row>
    </div>
  );
}

function ChatSettings() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  const personas = useLiveQuery(() => db.personas.toArray(), []) ?? [];
  return (
    <div className="panel set-card">
      <Row label={t("Default persona")}>
        <select className="select" value={s.defaultPersona} onChange={(e) => set({ defaultPersona: e.target.value })}>
          {personas.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t("Thinking on by default")} hint={t("The model reasons first. Smarter answers, but slower.")}>
        <Toggle value={s.thinking} onChange={(thinking) => set({ thinking })} />
      </Row>
      <Row label={t("Thinking depth")} hint={t("How long the model thinks when Think is on. High can take many minutes and fill the memory.")}>
        <Seg value={s.thinkDepth} options={[{ v: "low", label: t("Low") }, { v: "medium", label: t("Medium") }, { v: "high", label: t("High") }]} onChange={(thinkDepth) => set({ thinkDepth })} />
      </Row>
      <Row label={t("Send with Enter")} hint={t("Off: Ctrl+Enter sends, Enter makes a new line.")}>
        <Toggle value={s.sendOnEnter} onChange={(sendOnEnter) => set({ sendOnEnter })} />
      </Row>
      <Row label={t("Document parts per answer")} hint={t("How many pieces from your knowledge bases are given to the AI.")}>
        <Slider label="" value={s.ragTopK} min={2} max={16} step={1} onChange={(ragTopK) => set({ ragTopK })} />
      </Row>
    </div>
  );
}

function Personas() {
  const personas = useLiveQuery(() => db.personas.orderBy("createdAt").toArray(), []) ?? [];
  const [edit, setEdit] = useState<Persona | null>(null);
  return (
    <div>
      <div className="row mb">
        <span className="muted">{t("Personas are characters with their own instructions.")}</span>
        <span className="grow" />
        <button className="btn primary" onClick={() => setEdit({ id: uid(), name: "", emoji: "", systemPrompt: "", createdAt: Date.now() })}>
          <Plus size={14} /> {t("New persona")}
        </button>
      </div>
      <div className="cards">
        {personas.map((p) => (
          <div key={p.id} className="model-card panel">
            <div className="mc-top">
              <div className="mc-icon">
                <UserRound size={16} />
              </div>
              <div className="mc-title">
                <b>{p.name}</b>
                <span className="muted small ellipsis">{p.description}</span>
              </div>
            </div>
            <p className="muted small clamp3">{p.systemPrompt}</p>
            <div className="mc-actions">
              <button className="btn small" onClick={() => setEdit(p)}>
                <Pencil size={13} /> {t("Edit")}
              </button>
              {!p.builtin && (
                <button className="icon-btn" onClick={async () => (await askConfirm(t("Delete persona?"))) && db.personas.delete(p.id)}>
                  <Trash2 size={14} />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {edit && <PersonaModal p={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PersonaModal({ p, onClose }: { p: Persona; onClose: () => void }) {
  const [v, setV] = useState(p);
  return (
    <Modal title={t("Persona")} onClose={onClose} wide>
      <div className="row gap">
        <input className="input grow" placeholder={t("Name")} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />
      </div>
      <input className="input mt" placeholder={t("Short description")} value={v.description ?? ""} onChange={(e) => setV({ ...v, description: e.target.value })} />
      <label className="mt">{t("Instructions (system prompt)")}</label>
      <textarea className="input mono" rows={10} value={v.systemPrompt} onChange={(e) => setV({ ...v, systemPrompt: e.target.value })} />
      <Slider label={t("Temperature")} value={v.params?.temperature ?? 0.7} min={0} max={2} step={0.05} onChange={(temperature) => setV({ ...v, params: { ...v.params, temperature } })} />
      <div className="dlg-btns">
        <button className="btn ghost" onClick={onClose}>
          {t("Cancel")}
        </button>
        <button
          className="btn primary"
          disabled={!v.name.trim()}
          onClick={async () => {
            await db.personas.put(v);
            onClose();
          }}
        >
          {t("Save")}
        </button>
      </div>
    </Modal>
  );
}

function Prompts() {
  const prompts = useLiveQuery(() => db.prompts.toArray(), []) ?? [];
  const [edit, setEdit] = useState<PromptTpl | null>(null);
  return (
    <div>
      <div className="row mb">
        <span className="muted">{t("Type / in the chat box to use these.")}</span>
        <span className="grow" />
        <button className="btn primary" onClick={() => setEdit({ id: uid(), trigger: "", title: "", text: "", createdAt: Date.now() })}>
          <Plus size={14} /> {t("New shortcut")}
        </button>
      </div>
      <div className="list">
        {prompts.map((p) => (
          <div key={p.id} className="list-row panel">
            <b>/{p.trigger}</b>
            <span className="muted ellipsis">{p.title}</span>
            <span className="grow" />
            <button className="icon-btn tiny" onClick={() => setEdit(p)}>
              <Pencil size={13} />
            </button>
            <button className="icon-btn tiny" onClick={() => db.prompts.delete(p.id)}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>
      {edit && (
        <Modal title={t("Prompt shortcut")} onClose={() => setEdit(null)} wide>
          <div className="row gap">
            <input className="input" placeholder="trigger" value={edit.trigger} onChange={(e) => setEdit({ ...edit, trigger: e.target.value.replace(/\s/g, "") })} />
            <input className="input grow" placeholder={t("Title")} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
          </div>
          <textarea className="input mono mt" rows={8} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} />
          <div className="dlg-btns">
            <button
              className="btn primary"
              disabled={!edit.trigger}
              onClick={async () => {
                await db.prompts.put(edit);
                setEdit(null);
              }}
            >
              {t("Save")}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ModelSettings() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  const refresh = useStore((x) => x.refreshModels);
  const pick = async () => {
    const d = await open({ directory: true });
    return typeof d === "string" ? d : null;
  };
  return (
    <div className="panel set-card">
      <Row label={t("Model folders")} hint={t("NiceAI looks for .gguf files here.")}>
        <div className="col gap">
          {s.modelDirs.map((d, i) => (
            <div key={i} className="row gap">
              <code className="code-inline grow">{d}</code>
              <button className="icon-btn tiny" onClick={() => api.openPath(d)}>
                <FolderOpen size={13} />
              </button>
              <button className="icon-btn tiny" onClick={() => (set({ modelDirs: s.modelDirs.filter((_, j) => j !== i) }), setTimeout(refresh, 50))}>
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          <button
            className="btn small"
            onClick={async () => {
              const d = await pick();
              if (d) {
                set({ modelDirs: [...s.modelDirs, d] });
                setTimeout(refresh, 50);
              }
            }}
          >
            <Plus size={13} /> {t("Add folder")}
          </button>
        </div>
      </Row>
      <Row label={t("Download folder")}>
        <div className="row gap">
          <code className="code-inline grow">{s.downloadDir}</code>
          <button
            className="btn small"
            onClick={async () => {
              const d = await pick();
              if (d) set({ downloadDir: d });
            }}
          >
            {t("Change")}
          </button>
        </div>
      </Row>
      <Row label={t("GPU memory for other apps")} hint={t("Room the AI leaves free on the graphics card for your browser, desktop and games. Applies the next time a model loads.")}>
        <Seg
          value={String(s.vramReserve <= 900 ? 768 : s.vramReserve >= 2000 ? 2560 : 1280)}
          options={[
            { v: "768", label: t("Max speed") },
            { v: "1280", label: t("Normal") },
            { v: "2560", label: t("Gaming") },
          ]}
          onChange={(v) => set({ vramReserve: Number(v) })}
        />
      </Row>
      <Row label={t("Load last model on start")}>
        <Toggle value={s.autoLoad} onChange={(autoLoad) => set({ autoLoad })} />
      </Row>
    </div>
  );
}

function ApiSettings() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  return (
    <div className="panel set-card">
      <p className="muted small">{t("The loaded model is also served as an OpenAI-compatible API. Changes apply the next time you load a model.")}</p>
      <Row label={t("Who can connect")}>
        <Seg
          value={s.apiHost === "0.0.0.0" ? "lan" : "local"}
          options={[
            { v: "local", label: t("Only this PC") },
            { v: "lan", label: t("Home network") },
          ]}
          onChange={(v) => set({ apiHost: v === "lan" ? "0.0.0.0" : "127.0.0.1" })}
        />
      </Row>
      <Row label={t("Port")}>
        <input className="input num-in" type="number" value={s.apiPort} onChange={(e) => set({ apiPort: Number(e.target.value) || 8686 })} />
      </Row>
      <Row label={t("API key")} hint={t("Recommended when using the home network.")}>
        <div className="row gap">
          <input className="input mono" value={s.apiKey} placeholder={t("none")} onChange={(e) => set({ apiKey: e.target.value })} />
          <button className="btn small" onClick={() => set({ apiKey: "sk-" + crypto.randomUUID().replace(/-/g, "") })}>
            {t("Generate")}
          </button>
        </div>
      </Row>
    </div>
  );
}

function VoiceSettings() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  const models = useStore((x) => x.localModels);
  const [rec, setRec] = useState(false);
  const pickFile = async () => {
    const f = await open({ filters: [{ name: "Audio", extensions: ["wav", "mp3", "flac"] }] });
    if (typeof f === "string") set({ ttsSpeakerRef: f });
  };
  return (
    <div className="panel set-card">
      <Row label={t("Speech recognition model")} hint={t("Install it in Models → Add-ons.")}>
        <select className="select" value={s.asrModel ?? ""} onChange={(e) => set({ asrModel: e.target.value || null })}>
          <option value="">{t("Off")}</option>
          {models
            .filter((m) => m.kind === "asr")
            .map((m) => (
              <option key={m.path} value={m.path}>
                {m.file}
              </option>
            ))}
        </select>
      </Row>
      <Row label={t("Voice for reading aloud")}>
        <Seg
          value={s.ttsEngine}
          options={[
            { v: "espeak", label: t("Fast (robot)") },
            { v: "neural", label: t("Natural (AI)") },
          ]}
          onChange={(ttsEngine) => set({ ttsEngine })}
        />
      </Row>
      {s.ttsEngine === "neural" && (
        <>
          <Row label={t("Voice model")}>
            <select className="select" value={s.ttsModel ?? ""} onChange={(e) => set({ ttsModel: e.target.value || null })}>
              <option value="">{t("none – install in Add-ons")}</option>
              {models
                .filter((m) => m.kind === "tts")
                .map((m) => (
                  <option key={m.path} value={m.path}>
                    {m.file}
                  </option>
                ))}
            </select>
          </Row>
          <Row label={t("Voice to copy")} hint={t("A 5–15 second clip of a voice. The AI speaks like it.")}>
            <div className="row gap wrap">
              <code className="code-inline grow ellipsis">{s.ttsSpeakerRef?.split("/").pop() ?? t("default voice")}</code>
              <button className="btn small" onClick={pickFile}>
                <FolderOpen size={13} /> {t("File")}
              </button>
              <button
                className={`btn small ${rec ? "danger-btn" : ""}`}
                onClick={async () => {
                  if (!rec) {
                    await api.recStart();
                    setRec(true);
                  } else {
                    const wav = await api.recStop();
                    setRec(false);
                    const dir = (await api.engineInfo()).data_dir;
                    const path = `${dir}/my-voice.wav`;
                    await api.writeBinary(path, Array.from(new Uint8Array(wav)));
                    set({ ttsSpeakerRef: path });
                  }
                }}
              >
                {rec ? <Square size={12} /> : <Circle size={12} />} {rec ? t("Stop") : t("Record my voice")}
              </button>
              {s.ttsSpeakerRef && (
                <button className="icon-btn tiny" onClick={() => set({ ttsSpeakerRef: null })}>
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          </Row>
        </>
      )}
      <Row label={t("Speech language")}>
        <Seg value={s.ttsLang} options={[{ v: "auto", label: "Auto" }, { v: "de", label: "Deutsch" }, { v: "en", label: "English" }]} onChange={(ttsLang) => set({ ttsLang })} />
      </Row>
      <Row label={t("Read every answer aloud")}>
        <Toggle value={s.autoRead} onChange={(autoRead) => set({ autoRead })} />
      </Row>
      <Row label={t("Test")}>
        <div className="row gap">
          <button
            className="btn small"
            onClick={() =>
              speak(s.lang === "de" ? "Hallo! So klinge ich. Ich laufe komplett auf deinem Computer." : "Hello! This is how I sound. I run entirely on your computer.").catch((e) =>
                useStore.getState().toast(String(e), "error"),
              )
            }
          >
            <Volume2 size={13} /> {t("Play test")}
          </button>
          <button className="btn small ghost" onClick={() => stopSpeaking()}>
            <Square size={12} />
          </button>
        </div>
      </Row>
    </div>
  );
}

function WebSettings() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  return (
    <div className="panel set-card">
      <Row label={t("Search results per search")}>
        <Slider label="" value={s.webMaxResults} min={2} max={12} step={1} onChange={(webMaxResults) => set({ webMaxResults })} />
      </Row>
      <Row label={t("Extra tools with web search")} hint={t("Calculator and clock.")}>
        <Toggle value={s.toolsEnabled} onChange={(toolsEnabled) => set({ toolsEnabled })} />
      </Row>
      <p className="muted small">{t("Web search uses DuckDuckGo. Only your search words leave this PC – never your chats.")}</p>
    </div>
  );
}

function PcSettings() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  const allowed = usePc((x) => x.sessionAllowed);
  return (
    <div className="panel set-card">
      <p className="muted small">
        {t("Turn on the PC button in a chat or in the Code tab to let the AI use your computer: run commands, open apps, read and write files, take screenshots, change KDE settings and control mouse and keyboard.")}
      </p>
      <Row label={t("Permission mode")} hint={t("When the AI has to ask you before it does something.")}>
        <Seg
          value={s.pcMode}
          options={[
            { v: "ask_all", label: t("Ask always") },
            { v: "ask_risky", label: t("Ask for risky") },
            { v: "auto", label: t("Never ask") },
          ]}
          onChange={(pcMode) => set({ pcMode })}
        />
      </Row>
      <div className="pc-modes small">
        <p><b>{t("Ask always")}:</b> {t("every single action waits for your click.")}</p>
        <p><b>{t("Ask for risky")}:</b> {t("reading files, system info, media and volume run directly. Commands, changing files or settings, screenshots, opening apps and mouse/keyboard ask first.")}</p>
        <p><b>{t("Never ask")}:</b> {t("everything runs on its own. Fast, but the AI can break things or delete files by mistake.")}</p>
      </div>
      <Row label={t("Allowed for this session")} hint={t("Kinds of actions you clicked 'Always allow' for. Resets when NiceAI closes.")}>
        <div className="row gap wrap">
          <span className="muted small">{allowed.length ? allowed.join(", ") : t("none")}</span>
          {allowed.length > 0 && (
            <button className="btn small ghost" onClick={() => usePc.setState({ sessionAllowed: [] })}>
              {t("Reset")}
            </button>
          )}
        </div>
      </Row>
    </div>
  );
}

function DataSettings() {
  const file = useRef<HTMLInputElement>(null);
  const toast = useStore((x) => x.toast);
  const counts = useLiveQuery(async () => ({ chats: await db.chats.count(), msgs: await db.messages.count() }), []);
  return (
    <div className="panel set-card">
      <p className="muted">
        {counts?.chats ?? 0} {t("chats")} · {counts?.msgs ?? 0} {t("messages")}
      </p>
      <Row label={t("Backup everything")} hint={t("Chats, personas, shortcuts and knowledge bases as one file.")}>
        <button className="btn small" onClick={exportAll}>
          <Download size={13} /> {t("Export")}
        </button>
      </Row>
      <Row label={t("Restore backup")}>
        <input
          ref={file}
          type="file"
          accept=".json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              await importAll(await f.text());
              toast(t("Imported") + " ✓", "success");
            } catch (err) {
              toast(String(err), "error");
            }
          }}
        />
        <button className="btn small" onClick={() => file.current?.click()}>
          <Upload size={13} /> {t("Import")}
        </button>
      </Row>
      <Row label={t("Delete all chats")}>
        <button
          className="btn small danger-btn"
          onClick={async () => {
            if (!(await askConfirm(t("Really delete ALL chats? This cannot be undone.")))) return;
            await db.messages.clear();
            await db.chats.clear();
            useStore.getState().setChatId(null);
          }}
        >
          <Trash2 size={13} /> {t("Delete")}
        </button>
      </Row>
      <Row label={t("Reset settings")}>
        <button
          className="btn small ghost"
          onClick={async () => {
            if (await askConfirm(t("Reset all settings to default?"), false)) useStore.setState({ settings: { ...defaultSettings } });
          }}
        >
          {t("Reset")}
        </button>
      </Row>
    </div>
  );
}

function Keys() {
  const keys: [string, string][] = [
    ["Ctrl K", t("Command palette & search")],
    ["Ctrl N", t("New chat")],
    ["Ctrl B", t("Toggle sidebar")],
    ["Ctrl ,", t("Settings")],
    ["Enter", t("Send")],
    ["Shift Enter", t("New line")],
    ["Esc", t("Stop generating / stop voice")],
    ["/", t("Prompt shortcuts")],
  ];
  return (
    <div className="panel set-card">
      {keys.map(([k, d]) => (
        <div key={k} className="set-row">
          <span>{d}</span>
          <kbd>{k}</kbd>
        </div>
      ))}
    </div>
  );
}

function CodeSettings() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  const sub = s.subagents;
  const [test, setTest] = useState<string>("");
  const setSub = (p: Partial<typeof sub>) => set({ subagents: { ...sub, ...p } });
  const check = async () => {
    setTest(t("Checking…"));
    try {
      const base = sub.url.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
      const r = await fetch(`${base}/v1/models`, { headers: sub.key ? { Authorization: `Bearer ${sub.key}` } : {}, signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}${r.status === 401 ? " – wrong API key" : ""}`);
      const j = await r.json();
      setTest(`✓ ${t("Connected")}: ${j?.data?.[0]?.id ?? t("model ready")}`);
    } catch (e) {
      setTest(`✗ ${(e as Error).message}`);
    }
  };
  return (
    <div className="panel set-card">
      <Row
        label={t("Subagents")}
        hint={t("Helpers the coding agent can hand a sub-task to. Each has its own fresh memory and returns a short report. The agent only uses one when you ask for it.")}
      >
        <Seg
          value={sub.mode}
          options={[
            { v: "off", label: t("Off") },
            { v: "local", label: t("This PC") },
            { v: "remote", label: t("Another PC") },
          ]}
          onChange={(mode) => setSub({ mode })}
        />
      </Row>
      {sub.mode === "local" && <p className="muted small set-note">{t("Uses the model that is already loaded, one step at a time — no extra graphics memory.")}</p>}
      {sub.mode === "remote" && (
        <Row
          label={t("Subagent PC")}
          hint={t("Address of the other PC's NiceAI API, e.g. http://192.168.1.20:8686. On that PC: Settings → Local API → listen on the network and set an API key, then load a model. Works on your home network or through a VPN like Tailscale.")}
        >
          <div className="col gap">
            <input className="input mono" placeholder="http://192.168.1.20:8686" value={sub.url} onChange={(e) => setSub({ url: e.target.value })} />
            <input className="input mono" type="password" placeholder={t("API key of that PC (if it has one)")} value={sub.key} onChange={(e) => setSub({ key: e.target.value })} />
            <div className="row gap">
              <button className="btn small" disabled={!sub.url.trim()} onClick={check}>
                {t("Test connection")}
              </button>
              <span className="small muted">{test}</span>
            </div>
          </div>
        </Row>
      )}
      <Row
        label={t("API price for comparison")}
        hint={t("Code shows what each task would cost through a paid API. USD per million tokens; leave 'cached' empty if the provider has no cache discount.")}
      >
        <div className="col gap">
          <input className="input" value={s.apiPrice.label} placeholder={t("Model · provider")} onChange={(e) => set({ apiPrice: { ...s.apiPrice, label: e.target.value } })} />
          <div className="row gap">
            {(
              [
                ["inPerM", t("Input")],
                ["outPerM", t("Output")],
                ["cachedPerM", t("Cached input")],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="col grow small muted">
                {label}
                <input
                  className="input mono"
                  type="number"
                  min={0}
                  step={0.01}
                  value={s.apiPrice[k] ?? ""}
                  placeholder={k === "cachedPerM" ? "—" : "0"}
                  onChange={(e) => {
                    const v = e.target.value === "" ? null : Math.max(0, Number(e.target.value));
                    set({ apiPrice: { ...s.apiPrice, [k]: k === "cachedPerM" ? v : v ?? 0 } });
                  }}
                />
              </label>
            ))}
          </div>
        </div>
      </Row>
    </div>
  );
}

function UpdateSettings() {
  const s = useStore((x) => x.settings);
  const set = useStore((x) => x.set);
  const u = useUpdate();
  const how = u.info?.method === "deb" ? t("installed as a .deb package — updating asks for your password once") : u.info?.method === "binary" ? t("personal install — updates replace the program directly") : u.info ? t("this copy can't update itself (e.g. a development build)") : "";
  return (
    <div className="panel set-card">
      <Row label={t("Version")} hint={how}>
        <div className="row gap">
          <span className="mono">{u.info?.current ?? "…"}</span>
          {u.info && (u.info.available ? <span className="tag accent">{u.info.latest} {t("available")}</span> : <span className="tag ok">{t("up to date")}</span>)}
        </div>
      </Row>
      <Row label={t("Check for updates automatically")} hint={t("At start and every 30 minutes. You always decide when to install.")}>
        <Toggle value={s.autoUpdateCheck} onChange={(v) => set({ autoUpdateCheck: v })} />
      </Row>
      <div className="row gap">
        <button className="btn" disabled={u.phase === "checking"} onClick={() => checkForUpdate(true)}>
          <RefreshCw size={14} className={u.phase === "checking" ? "spin" : ""} /> {t("Check now")}
        </button>
        {u.info?.available && u.phase !== "ready" && u.info.method !== "manual" && (
          <button className="btn primary" disabled={u.phase === "download" || u.phase === "install"} onClick={() => installUpdate()}>
            {t("Update to")} {u.info.latest}
          </button>
        )}
        {u.phase === "ready" && (
          <button className="btn primary" onClick={() => restartApp()}>
            {t("Restart now")}
          </button>
        )}
        {u.lastCheck > 0 && <span className="muted small">{t("Last check")}: {new Date(u.lastCheck).toLocaleTimeString()}</span>}
      </div>
      {u.error && u.phase === "error" && <div className="msg-error small">{u.error}</div>}
    </div>
  );
}
