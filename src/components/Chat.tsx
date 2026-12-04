import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  ArrowUp, Square, Paperclip, Mic, MicOff, Globe, Brain, BookOpen, Copy, RefreshCw, Pencil, Trash2, Volume2, ChevronLeft,
  ChevronRight, ChevronDown, X, FileText, Image as ImageIcon, Loader2, Check, Sliders, Cpu, Wrench, AlertTriangle,
  Link2, Zap, Rocket, GitBranch, Play, Power, PanelLeft, Monitor, Code2, Film, ArrowRight, Download,
} from "lucide-react";
import { db, deepestLeaf, pathFrom, uid, type Attachment, type Chat, type Message } from "../lib/db";
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { generate, sendMessage, stopGeneration } from "../lib/llm";
import { renderMarkdown, langExt } from "../lib/markdown";
import { fileToText, imageToDataUrl, isImage } from "../lib/files";
import { cancelRecording, speak, startRecording, stopAndTranscribe, stopSpeaking } from "../lib/voice";
import { saveCode } from "./exporters";
import { Chaser, Modal, SegBox, Slider, Toggle, motionOn, useClickOutside } from "./ui";
import { askConfirm } from "./dialogs";
import { ThinkBox } from "./ThinkBox";
import { PcApproval } from "./PcApproval";
import { fmtBytes } from "../lib/api";
import { modelLabel, quantOf } from "../lib/fit";
import { useCreate, type CreateModelId } from "../lib/create";

const NO_MESSAGES: Message[] = [];

export function ChatView() {
  const chatId = useStore((s) => s.chatId);
  // Each result carries the chat id it belongs to: while a newly opened chat is still loading,
  // the hook hands back the previous chat's data, and that must not be shown under the new id.
  const chatQ = useLiveQuery(async () => ({ id: chatId, chat: chatId ? ((await db.chats.get(chatId)) ?? null) : null }), [chatId]);
  const msgQ = useLiveQuery(async () => ({ id: chatId, list: chatId ? await db.messages.where("chatId").equals(chatId).toArray() : NO_MESSAGES }), [chatId]);
  const ready = chatQ?.id === chatId && msgQ?.id === chatId;
  const chat = ready ? chatQ!.chat : null;
  const messages = ready ? msgQ!.list : NO_MESSAGES;
  const loading = !!chatId && !ready;
  const path = useMemo(() => (chat ? pathFrom(messages, chat.leafId ?? null) : []), [messages, chat]);
  /** home = no conversation yet: headline + input box in the middle of the page */
  const home = !loading && (!chat || path.length === 0);
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const generating = useStore((s) => !!(chatId && s.generating[chatId]));

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  useEffect(() => {
    stick.current = true;
  }, [chatId]);

  // The input box glides between the middle of the page (home) and the bottom (conversation).
  const wasHome = useRef(home);
  const lastTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = root.current?.querySelector<HTMLElement>(":scope > .composer-wrap");
    if (!box) return;
    const top = box.offsetTop - (root.current?.scrollTop ?? 0);
    if (wasHome.current !== home && lastTop.current !== null && motionOn()) {
      const dy = lastTop.current - top;
      if (Math.abs(dy) > 6) box.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }], { duration: 520, easing: "cubic-bezier(0.16, 1, 0.3, 1)" });
    }
    wasHome.current = home;
    lastTop.current = top;
  });

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  return (
    <div className={`chat ${home ? "is-home" : ""}`} ref={root}>
      <ChatHeader chat={chat} />
      <div className="messages" ref={scroller} onScroll={onScroll}>
        {home ? (
          <HomeHero />
        ) : chat ? (
          <div className="msg-col" key={chat.id}>
            {path.map((m, i) => (
              <MessageItem
                key={m.id}
                msg={m}
                all={messages}
                chat={chat}
                streaming={generating && i === path.length - 1 && m.role === "assistant"}
              />
            ))}
          </div>
        ) : null}
      </div>
      <Composer chat={chat} generating={generating} home={home} />
      {home && <HomeFoot />}
    </div>
  );
}

/* ---------------- Header ---------------- */

function ChatHeader({ chat }: { chat: Chat | null }) {
  const personas = useLiveQuery(() => db.personas.orderBy("createdAt").toArray(), []) ?? [];
  const settings = useStore((s) => s.settings);
  const set = useStore((s) => s.set);
  const [showParams, setShowParams] = useState(false);
  const [showSys, setShowSys] = useState(false);
  const personaId = chat?.personaId ?? settings.defaultPersona;
  const persona = personas.find((p) => p.id === personaId);

  const setPersona = (id: string) => {
    if (chat) db.chats.update(chat.id, { personaId: id });
    else set({ defaultPersona: id });
  };

  const sidebar = useStore((s) => s.sidebar);
  return (
    <div className="chat-head">
      {!sidebar && (
        <button className="icon-btn" title={t("Toggle sidebar")} onClick={() => useStore.getState().toggleSidebar()}>
          <PanelLeft size={16} />
        </button>
      )}
      <div className="persona-pick">
        <select className="select" value={personaId} onChange={(e) => setPersona(e.target.value)}>
          {personas.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="chat-title ellipsis">{chat?.title ?? ""}</div>
      <div className="grow" />
      <ModelPill />
      {chat && (
        <button className="icon-btn" title={t("System prompt")} onClick={() => setShowSys(true)}>
          <FileText size={16} />
        </button>
      )}
      <button className="icon-btn" title={t("Generation settings")} onClick={() => setShowParams(true)}>
        <Sliders size={16} />
      </button>
      {showParams && <ParamsModal chat={chat} onClose={() => setShowParams(false)} />}
      {showSys && chat && <SystemModal chat={chat} placeholder={persona?.systemPrompt ?? ""} onClose={() => setShowSys(false)} />}
    </div>
  );
}

/**
 * Versions of the same model in one folder → Quality (bigger) / Fast (smaller).
 * With three or more versions the smallest becomes Flash and the next one Fast.
 */
export function speedPair(
  models: { path: string; dir: string; size: number; kind: string }[],
  s: { qualityModel: string | null; fastModel: string | null; defaultModel: string | null },
): { quality: string; fast: string; flash: string | null } | null {
  const llms = models.filter((m) => m.kind === "llm");
  const dir = llms.find((m) => m.path === s.defaultModel)?.dir ?? llms[0]?.dir;
  const same = llms.filter((m) => m.dir === dir).sort((x, y) => y.size - x.size);
  if (s.qualityModel && s.fastModel && llms.some((m) => m.path === s.qualityModel) && llms.some((m) => m.path === s.fastModel)) {
    const flash = same.length >= 3 ? same[same.length - 1].path : null;
    return { quality: s.qualityModel, fast: s.fastModel, flash: flash !== s.qualityModel && flash !== s.fastModel ? flash : null };
  }
  if (same.length < 2) return null;
  const flash = same.length >= 3 ? same[same.length - 1] : null;
  const fast = flash ? same[same.length - 2] : same[same.length - 1];
  // Quality = the biggest file that still is no larger than the graphics card (bigger ones are mostly in slow RAM)
  const vram = useStore.getState().stats?.gpu?.mem_total ?? 0;
  const quality = same.find((m) => m !== fast && m !== flash && (!vram || m.size <= vram)) ?? same[0];
  if (quality === fast) return null;
  return { quality: quality.path, fast: fast.path, flash: flash?.path ?? null };
}

export function ModelPill() {
  const chat = useStore((s) => s.engines.chat);
  const models = useStore((s) => s.localModels);
  const loadModel = useStore((s) => s.loadModel);
  const unload = useStore((s) => s.unloadModel);
  const setPage = useStore((s) => s.setPage);
  const [open, setOpen] = useState(false);
  const ref = useClickOutside<HTMLDivElement>(() => setOpen(false));
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (chat?.status !== "loading") return;
    const i = setInterval(() => setElapsed(Math.round((Date.now() - (chat.loadStarted ?? Date.now())) / 1000)), 500);
    return () => clearInterval(i);
  }, [chat?.status, chat?.loadStarted]);
  const file = chat?.model?.split("/").pop() ?? "";
  const name = file ? `${modelLabel(file)} · ${quantOf(file)}` : "";
  const llms = models.filter((m) => m.kind === "llm");
  const status = chat?.status ?? "off";
  const pair = useMemo(() => speedPair(models, useStore.getState().settings), [models]);
  const current = pair && chat?.model ? (chat.model === pair.fast ? "fast" : chat.model === pair.quality ? "quality" : chat.model === pair.flash ? "flash" : null) : null;
  return (
    <>
    {pair && (
      <SegBox
        className="speed-seg"
        title={pair.flash ? t("Quality = best answers. Fast = quicker, nearly as good. Flash = quickest, simpler answers.") : t("Quality = best answers. Fast = fits fully on the GPU, several times faster.")}
      >
        <button className={current === "quality" ? "on" : ""} disabled={status === "loading"} onClick={() => current !== "quality" && loadModel(pair.quality)}>
          {t("Quality")}
        </button>
        <button className={current === "fast" ? "on" : ""} disabled={status === "loading"} onClick={() => current !== "fast" && loadModel(pair.fast)}>
          <Zap size={12} /> {t("Fast")}
        </button>
        {pair.flash && (
          <button className={current === "flash" ? "on" : ""} disabled={status === "loading"} onClick={() => current !== "flash" && pair.flash && loadModel(pair.flash)}>
            <Rocket size={12} /> {t("Flash")}
          </button>
        )}
      </SegBox>
    )}
    <div className="model-pill-wrap" ref={ref}>
      <button className={`model-pill st-${status}`} onClick={() => setOpen(!open)}>
        <span className="dot" />
        {status === "loading" ? (
          <>
            {t("Loading")} {elapsed}s…
          </>
        ) : status === "ready" ? (
          <span className="ellipsis">{name}</span>
        ) : status === "error" ? (
          t("Error – click")
        ) : (
          t("No model loaded")
        )}
        {chat?.vision && status === "ready" && <ImageIcon size={12} className="muted" />}
        <ChevronDown size={13} />
      </button>
      {open && (
        <div className="menu panel model-menu">
          {status === "error" && <pre className="err-box">{chat?.error}</pre>}
          {llms.length === 0 && <div className="muted small pad">{t("No models found. Download one in Models.")}</div>}
          {llms.map((m) => (
            <button
              key={m.path}
              className={chat?.model === m.path ? "on" : ""}
              onClick={() => {
                setOpen(false);
                loadModel(m.path);
              }}
            >
              <Cpu size={13} />
              <span className="ellipsis" title={m.file}>
                {modelLabel(m.file)} <span className="muted">{quantOf(m.file)}</span>
              </span>
              {pair && (m.path === pair.quality || m.path === pair.fast) && <span className="tag">{m.path === pair.fast ? t("Fast") : t("Quality")}</span>}
              <span className="grow" />
              <span className="muted small">{fmtBytes(m.size)}</span>
            </button>
          ))}
          <div className="menu-sep" />
          {status !== "off" && (
            <button onClick={() => (unload(), setOpen(false))}>
              <Power size={13} /> {t("Unload model")}
            </button>
          )}
          <button onClick={() => (setPage("models"), setOpen(false))}>
            <Sliders size={13} /> {t("Manage models…")}
          </button>
        </div>
      )}
    </div>
    </>
  );
}

function ParamsModal({ chat, onClose }: { chat: Chat | null; onClose: () => void }) {
  const settings = useStore((s) => s.settings);
  const set = useStore((s) => s.set);
  const [scope, setScope] = useState<"chat" | "global">(chat ? "chat" : "global");
  const p = scope === "chat" && chat ? { ...settings.sampling, ...chat.params } : settings.sampling;
  const upd = (k: string, v: number) => {
    if (scope === "chat" && chat) db.chats.update(chat.id, { params: { ...chat.params, [k]: v } });
    else set({ sampling: { ...settings.sampling, [k]: v } });
  };
  return (
    <Modal title={t("Generation settings")} onClose={onClose}>
      {chat && (
        <SegBox className="mb">
          <button className={scope === "chat" ? "on" : ""} onClick={() => setScope("chat")}>
            {t("This chat")}
          </button>
          <button className={scope === "global" ? "on" : ""} onClick={() => setScope("global")}>
            {t("Default for all chats")}
          </button>
        </SegBox>
      )}
      <div className="grid2">
        <Slider label={t("Temperature")} hint={t("Higher = more creative, lower = more focused")} value={p.temperature ?? 0.7} min={0} max={2} step={0.05} onChange={(v) => upd("temperature", v)} />
        <Slider label="Top P" value={p.top_p ?? 0.8} min={0} max={1} step={0.01} onChange={(v) => upd("top_p", v)} />
        <Slider label="Top K" value={p.top_k ?? 20} min={0} max={200} step={1} onChange={(v) => upd("top_k", v)} />
        <Slider label="Min P" value={p.min_p ?? 0} min={0} max={0.5} step={0.01} onChange={(v) => upd("min_p", v)} />
        <Slider label={t("Repeat penalty")} value={p.repeat_penalty ?? 1} min={0.8} max={1.5} step={0.01} onChange={(v) => upd("repeat_penalty", v)} />
        <Slider label={t("Presence penalty")} value={p.presence_penalty ?? 0} min={-2} max={2} step={0.05} onChange={(v) => upd("presence_penalty", v)} />
        <Slider label={t("Max answer tokens (-1 = no limit)")} value={p.max_tokens ?? -1} min={-1} max={32768} step={1} onChange={(v) => upd("max_tokens", v)} />
        <Slider label={t("Seed (-1 = random)")} value={p.seed ?? -1} min={-1} max={99999} step={1} onChange={(v) => upd("seed", v)} />
      </div>
      <div className="row gap mt">
        <span className="muted small">{t("Qwen recommends: thinking T 0.6 / P 0.95 · normal T 0.7 / P 0.8, Top K 20")}</span>
        <span className="grow" />
        {scope === "chat" && chat && (
          <button className="btn ghost" onClick={() => db.chats.update(chat.id, { params: {} })}>
            {t("Reset")}
          </button>
        )}
      </div>
    </Modal>
  );
}

function SystemModal({ chat, placeholder, onClose }: { chat: Chat; placeholder: string; onClose: () => void }) {
  const [v, setV] = useState(chat.systemPrompt ?? "");
  return (
    <Modal title={t("System prompt for this chat")} onClose={onClose} wide>
      <p className="muted small">{t("Leave empty to use the persona's prompt.")}</p>
      <textarea className="input mono" rows={10} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} />
      <div className="dlg-btns">
        <button className="btn ghost" onClick={onClose}>
          {t("Cancel")}
        </button>
        <button
          className="btn primary"
          onClick={() => {
            db.chats.update(chat.id, { systemPrompt: v });
            onClose();
          }}
        >
          {t("Save")}
        </button>
      </div>
    </Modal>
  );
}

/* ---------------- Home (no conversation yet) ---------------- */

/** The headline is whatever is on the machine right now: the loaded model and its state. */
function HomeHero() {
  const chat = useStore((s) => s.engines.chat);
  const img = useStore((s) => s.engines.image);
  const allModels = useStore((s) => s.localModels);
  const tps = useStore((s) => s.tps);
  const models = useMemo(() => allModels.filter((m) => m.kind === "llm"), [allModels]);
  const loadModel = useStore((s) => s.loadModel);
  const setPage = useStore((s) => s.setPage);
  const pair = useMemo(() => speedPair(allModels, useStore.getState().settings), [allModels]);
  const file = chat?.model?.split("/").pop() ?? "";
  const mode = pair && chat?.model ? (chat.model === pair.fast ? t("Fast") : chat.model === pair.quality ? t("Quality") : chat.model === pair.flash ? t("Flash") : "") : "";
  const status = chat?.status ?? "off";

  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (status !== "loading") return;
    const tick = () => setElapsed(Math.round((Date.now() - (chat?.loadStarted ?? Date.now())) / 1000));
    tick();
    const i = setInterval(tick, 500);
    return () => clearInterval(i);
  }, [status, chat?.loadStarted]);

  // "Qwen3.8 27B" → the size is set a bit quieter than the name
  const name = () => {
    const words = modelLabel(file).split(" ");
    if (words.length < 2) return words[0];
    return (
      <>
        {words.slice(0, -1).join(" ")} <span className="dim">{words[words.length - 1]}</span>
      </>
    );
  };

  let title: React.ReactNode;
  let line: React.ReactNode;
  let acts: React.ReactNode = null;
  if (status === "ready") {
    title = name();
    line = (
      <>
        <span className="dot st-ready" />
        <span className="ok-txt">{t("ready")}</span>
        {mode && (
          <>
            <i className="sep" />
            <span>{mode}</span>
          </>
        )}
        <i className="sep" />
        <span>{quantOf(file)}</span>
        {chat?.nCtx ? (
          <>
            <i className="sep" />
            <span>
              {(chat.nCtx / 1000).toFixed(0)}k {t("context")}
            </span>
          </>
        ) : null}
        {tps > 0 && (
          <>
            <i className="sep" />
            <span>{tps.toFixed(1)} tok/s</span>
          </>
        )}
      </>
    );
  } else if (status === "loading") {
    title = name();
    line = (
      <>
        <Chaser />
        <span>
          {t("Loading…")} {elapsed}s
        </span>
      </>
    );
  } else if (status === "error") {
    title = t("The chat model stopped");
    line = (
      <span className="plain err-text ellipsis" title={chat?.error}>
        {chat?.error?.split("\n")[0]}
      </span>
    );
    acts = chat?.model ? (
      <button className="btn" onClick={() => loadModel(chat.model!)}>
        <RefreshCw size={13} /> {t("Try again")}
      </button>
    ) : null;
  } else if (img && img.status !== "off") {
    title = t("The graphics card is busy with pictures");
    line = <span className="plain">{t("The chat model comes back automatically when you send a message.")}</span>;
  } else if (models.length) {
    title = t("No chat model loaded");
    line = <span className="plain">{t("Start one – it loads automatically next time.")}</span>;
    acts = pair ? (
      <>
        <button className="btn primary" onClick={() => loadModel(pair.fast)}>
          <Zap size={13} /> {t("Fast")}
        </button>
        <button className="btn" onClick={() => loadModel(pair.quality)}>
          <Play size={13} /> {t("Quality")}
        </button>
      </>
    ) : (
      models.slice(0, 2).map((m) => (
        <button key={m.path} className="btn" title={m.file} onClick={() => loadModel(m.path)}>
          <Play size={13} /> {modelLabel(m.file)} <span className="muted small">{quantOf(m.file)}</span>
        </button>
      ))
    );
  } else {
    title = t("No model yet");
    line = <span className="plain">{t("Download a model to start chatting.")}</span>;
    acts = (
      <button className="btn primary" onClick={() => setPage("models")}>
        <Download size={13} /> {t("Download a model")}
      </button>
    );
  }

  return (
    <div className="home">
      <h1 className="home-title">{title}</h1>
      <div className="home-status">{line}</div>
      {acts && <div className="home-acts">{acts}</div>}
    </div>
  );
}

/** Below the input box: the other things NiceAI can do, as a plain index. */
function HomeFoot() {
  const setPage = useStore((s) => s.setPage);
  const rows = [
    { icon: Code2, title: t("Code"), text: t("Build or fix a project with the AI"), go: () => setPage("code") },
    { icon: ImageIcon, title: t("Create image"), text: t("Make pictures from a description"), go: () => openCreate("qwen-image") },
    { icon: Film, title: t("Create video"), text: t("Short clips from text or a picture"), go: () => openCreate("wan22") },
    { icon: BookOpen, title: t("Knowledge"), text: t("Ask questions about your documents"), go: () => setPage("knowledge") },
  ];
  return (
    <div className="home-foot">
      <div className="home-index">
        {rows.map((x, i) => (
          <button key={x.title} className="home-go" style={{ "--i": i } as React.CSSProperties} onClick={x.go}>
            <x.icon size={16} />
            <b>{x.title}</b>
            <span className="desc">{x.text}</span>
            <ArrowRight size={15} className="arr" />
          </button>
        ))}
      </div>
      <div className="home-keys">
        <span>
          <kbd>/</kbd> {t("Prompt shortcuts")}
        </span>
        <span>
          <kbd>Ctrl K</kbd> {t("Search")}
        </span>
        <span>
          <kbd>Shift Enter</kbd> {t("New line")}
        </span>
      </div>
    </div>
  );
}

function openCreate(id: CreateModelId) {
  const last = localStorage.getItem("niceai-create-last-video") as CreateModelId | null;
  useCreate.getState().setModel(id === "wan22" && last ? last : id);
  useStore.getState().setPage("create");
}

/* ---------------- Message ---------------- */

const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  const html = useMemo(() => renderMarkdown(text, streaming), [text, streaming]);
  const setArtifact = useStore((s) => s.setArtifact);
  const onClick = useCallback(
    (e: React.MouseEvent) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>(".code-btn");
      if (!btn) return;
      const block = btn.closest(".codeblock")!;
      const code = (block.querySelector("textarea.code-raw") as HTMLTextAreaElement).value;
      const lang = block.getAttribute("data-lang") || "";
      const act = btn.dataset.act;
      if (act === "copy") {
        navigator.clipboard.writeText(code);
        btn.textContent = "✓";
        setTimeout(() => (btn.textContent = "Copy"), 1200);
      } else if (act === "preview") setArtifact({ code, lang: lang || "html" });
      else if (act === "save") saveCode(code, langExt(lang));
    },
    [setArtifact],
  );
  return <div className={`md ${streaming ? "streaming" : ""}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
});

function ToolSteps({ steps }: { steps: NonNullable<Message["steps"]> }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="tool-steps">
      {steps.map((s) => {
        let args = s.args;
        try {
          const a = JSON.parse(s.args);
          args = a.query ?? a.url ?? a.expression ?? s.args;
        } catch {
          /* raw */
        }
        const Icon = s.name === "web_search" ? Globe : s.name === "fetch_url" ? Link2 : s.name.startsWith("pc_") ? Monitor : Wrench;
        return (
          <div key={s.id} className={`tool-step ${s.status}`}>
            <button className="tool-head" onClick={() => setOpen(open === s.id ? null : s.id)}>
              {s.status === "running" ? <Loader2 size={13} className="spin" /> : s.status === "error" ? <AlertTriangle size={13} /> : <Icon size={13} />}
              <span className="tool-name">{s.name.replace("_", " ")}</span>
              <span className="ellipsis muted">{args}</span>
              <ChevronDown size={12} className={`chev ${open === s.id ? "open" : ""}`} />
            </button>
            {s.image && <img className="tool-thumb" src={s.image} />}
            {open === s.id && s.result && <pre className="tool-result">{s.result}</pre>}
          </div>
        );
      })}
    </div>
  );
}

function BranchNav({ msg, all, chat }: { msg: Message; all: Message[]; chat: Chat }) {
  const sibs = all.filter((m) => m.parentId === msg.parentId && m.role === msg.role).sort((a, b) => a.createdAt - b.createdAt);
  if (sibs.length < 2) return null;
  const i = sibs.findIndex((s) => s.id === msg.id);
  const go = (d: number) => {
    const target = sibs[(i + d + sibs.length) % sibs.length];
    db.chats.update(chat.id, { leafId: deepestLeaf(all, target.id) });
  };
  return (
    <span className="branch-nav">
      <button className="icon-btn tiny" onClick={() => go(-1)}>
        <ChevronLeft size={13} />
      </button>
      <GitBranch size={11} />
      {i + 1}/{sibs.length}
      <button className="icon-btn tiny" onClick={() => go(1)}>
        <ChevronRight size={13} />
      </button>
    </span>
  );
}

function MessageItem({ msg, all, chat, streaming }: { msg: Message; all: Message[]; chat: Chat; streaming: boolean }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(msg.content);
  const [copied, setCopied] = useState(false);
  const [viewImg, setViewImg] = useState<string | null>(null);

  const copy = () => {
    navigator.clipboard.writeText(msg.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const regenerate = () => {
    if (msg.parentId) generate(chat.id, msg.parentId);
  };

  const saveEdit = async (resend: boolean) => {
    setEditing(false);
    if (msg.role === "user") {
      if (!resend) {
        await db.messages.update(msg.id, { content: draft });
        return;
      }
      // new branch with edited text
      const m: Message = { ...msg, id: uid(), content: draft, createdAt: Date.now() };
      await db.messages.add(m);
      await db.chats.update(chat.id, { leafId: m.id });
      generate(chat.id, m.id);
    } else {
      await db.messages.update(msg.id, { content: draft });
    }
  };

  const remove = async () => {
    if (!(await askConfirm(t("Delete this message and everything after it?")))) return;
    const toDel = new Set<string>([msg.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const m of all) if (m.parentId && toDel.has(m.parentId) && !toDel.has(m.id)) (toDel.add(m.id), (grew = true));
    }
    await db.messages.bulkDelete([...toDel]);
    const remaining = all.filter((m) => !toDel.has(m.id));
    const leaf = msg.parentId && remaining.find((m) => m.id === msg.parentId) ? deepestLeaf(remaining, msg.parentId) : null;
    await db.chats.update(chat.id, { leafId: leaf });
  };

  if (msg.role === "user") {
    return (
      <div className="msg user">
        <div className="bubble">
          {msg.images && (
            <div className="msg-images">
              {msg.images.map((src, i) => (
                <img key={i} src={src} onClick={() => setViewImg(src)} />
              ))}
            </div>
          )}
          {msg.files && (
            <div className="msg-files">
              {msg.files.map((f) => (
                <span key={f.name} className="file-chip">
                  <FileText size={12} /> {f.name} <span className="muted small">{(f.chars / 1000).toFixed(1)}k</span>
                </span>
              ))}
            </div>
          )}
          {editing ? (
            <div className="edit-box">
              <textarea className="input" value={draft} rows={Math.min(14, draft.split("\n").length + 1)} onChange={(e) => setDraft(e.target.value)} autoFocus />
              <div className="dlg-btns">
                <button className="btn ghost" onClick={() => setEditing(false)}>
                  {t("Cancel")}
                </button>
                <button className="btn" onClick={() => saveEdit(false)}>
                  {t("Save")}
                </button>
                <button className="btn primary" onClick={() => saveEdit(true)}>
                  {t("Send as new branch")}
                </button>
              </div>
            </div>
          ) : (
            <div className="user-text">{msg.content}</div>
          )}
        </div>
        <div className="msg-actions">
          <span className="msg-when">{new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
          <BranchNav msg={msg} all={all} chat={chat} />
          <button className="icon-btn tiny" title={t("Edit")} onClick={() => (setDraft(msg.content), setEditing(true))}>
            <Pencil size={13} />
          </button>
          <button className="icon-btn tiny" title={t("Copy")} onClick={copy}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
          <button className="icon-btn tiny" title={t("Delete")} onClick={remove}>
            <Trash2 size={13} />
          </button>
        </div>
        {viewImg && (
          <div className="lightbox" onClick={() => setViewImg(null)}>
            <img src={viewImg} />
          </div>
        )}
      </div>
    );
  }

  const waiting = streaming && !msg.content && !msg.reasoning && !(msg.steps?.length);
  return (
    <div className="msg assistant">
      <div className="msg-label">
        {modelLabel(msg.model)}
        <span className="muted small">{new Date(msg.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
      <div className="msg-body">
        {msg.reasoning && <ThinkBox text={msg.reasoning} live={streaming && !msg.content} ms={msg.stats?.thinkMs} />}
        {msg.steps && msg.steps.length > 0 && <ToolSteps steps={msg.steps} />}
        {waiting && (
          <div className="generating">
            <Chaser /> {t("Generating…")}
          </div>
        )}
        {editing ? (
          <div className="edit-box">
            <textarea className="input mono" value={draft} rows={Math.min(20, draft.split("\n").length + 1)} onChange={(e) => setDraft(e.target.value)} autoFocus />
            <div className="dlg-btns">
              <button className="btn ghost" onClick={() => setEditing(false)}>
                {t("Cancel")}
              </button>
              <button className="btn primary" onClick={() => saveEdit(false)}>
                {t("Save")}
              </button>
            </div>
          </div>
        ) : (
          msg.content && <Markdown text={msg.content} streaming={streaming} />
        )}
        {msg.error && (
          <div className="msg-error">
            <AlertTriangle size={14} /> {msg.error}
          </div>
        )}
        {msg.sources && msg.sources.length > 0 && !streaming && (
          <div className="sources">
            {msg.sources.map((s) =>
              s.url ? (
                <a key={s.n} className="source" href={s.url} target="_blank" rel="noreferrer" title={s.snippet}>
                  <span className="src-n">{s.n}</span>
                  <span className="ellipsis">{s.title}</span>
                </a>
              ) : (
                <span key={s.n} className="source" title={s.snippet}>
                  <span className="src-n">{s.n}</span>
                  <BookOpen size={11} />
                  <span className="ellipsis">{s.title}</span>
                </span>
              ),
            )}
          </div>
        )}
        {!streaming && (
          <div className="msg-actions left">
            <BranchNav msg={msg} all={all} chat={chat} />
            <button className="icon-btn tiny" title={t("Copy")} onClick={copy}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
            <button className="icon-btn tiny" title={t("Regenerate (new branch)")} onClick={regenerate}>
              <RefreshCw size={13} />
            </button>
            <button className="icon-btn tiny" title={t("Read aloud")} onClick={() => speak(msg.content).catch((e) => useStore.getState().toast(String(e), "error"))}>
              <Volume2 size={13} />
            </button>
            <button className="icon-btn tiny" title={t("Edit")} onClick={() => (setDraft(msg.content), setEditing(true))}>
              <Pencil size={13} />
            </button>
            <button className="icon-btn tiny" title={t("Delete")} onClick={remove}>
              <Trash2 size={13} />
            </button>
            {msg.stats?.tokens ? (
              <span className="msg-stats">
                {msg.stats.tps?.toFixed(1)} tok/s · {msg.stats.tokens} tok · {((msg.stats.ms ?? 0) / 1000).toFixed(1)}s
                {msg.stats.promptTokens ? ` · ${t("prompt")} ${msg.stats.promptTokens}` : ""}
              </span>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- Composer ---------------- */

function Composer({ chat, generating, home }: { chat: Chat | null; generating: boolean; home: boolean }) {
  const settings = useStore((s) => s.settings);
  const engine = useStore((s) => s.engines.chat);
  const chatId = useStore((s) => s.chatId);
  const toast = useStore((s) => s.toast);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [rec, setRec] = useState<"off" | "rec" | "busy">("off");
  const [drag, setDrag] = useState(false);
  const [kbOpen, setKbOpen] = useState(false);
  const [slashIdx, setSlashIdx] = useState(0);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const kbRef = useClickOutside<HTMLDivElement>(() => setKbOpen(false));
  const kbs = useLiveQuery(() => db.kbs.toArray(), []) ?? [];
  const prompts = useLiveQuery(() => db.prompts.toArray(), []) ?? [];

  // pending chat-level toggles for a not-yet-created chat
  const [pendingWeb, setPendingWeb] = useState(false);
  const [pendingKbs, setPendingKbs] = useState<string[]>([]);
  const [pendingThink, setPendingThink] = useState<boolean | null>(null);
  const web = chat ? !!chat.web : pendingWeb;
  const [pendingPc, setPendingPc] = useState(false);
  const pc = chat ? !!chat.pc : pendingPc;
  const setPc = (v: boolean) => (chat ? db.chats.update(chat.id, { pc: v }) : setPendingPc(v));
  const kbIds = chat ? chat.kbIds ?? [] : pendingKbs;
  const thinking = chat ? chat.thinking ?? settings.thinking : pendingThink ?? settings.thinking;

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(320, el.scrollHeight) + "px";
  }, [text]);

  useEffect(() => {
    ta.current?.focus();
    setPendingWeb(false);
    setPendingKbs([]);
    setPendingThink(null);
  }, [chatId]);

  const slash = text.startsWith("/") && !text.includes(" ") && !text.includes("\n") ? text.slice(1).toLowerCase() : null;
  const slashList = slash !== null ? prompts.filter((p) => p.trigger.startsWith(slash) || p.title.toLowerCase().includes(slash)) : [];

  const addFiles = async (list: FileList | File[]) => {
    setBusy(true);
    try {
      for (const f of Array.from(list)) {
        if (isImage(f)) {
          if (engine?.status === "ready" && !engine.vision) toast(t("This model can't see images (no vision projector)."), "error");
          setImages((x) => [...x, ""]);
          const url = await imageToDataUrl(f);
          setImages((x) => {
            const i = x.indexOf("");
            const c = [...x];
            c[i >= 0 ? i : c.length] = url;
            return c;
          });
        } else {
          const txt = await fileToText(f);
          setFiles((x) => [...x, { name: f.name, text: txt, chars: txt.length }]);
          if (txt.length > 60000) toast(`${f.name}: ${t("very long – may not fit the context")}`, "info");
        }
      }
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const setWeb = (v: boolean) => (chat ? db.chats.update(chat.id, { web: v }) : setPendingWeb(v));
  const setThink = (v: boolean) => (chat ? db.chats.update(chat.id, { thinking: v }) : setPendingThink(v));
  const toggleKb = (id: string) => {
    const next = kbIds.includes(id) ? kbIds.filter((x) => x !== id) : [...kbIds, id];
    if (chat) db.chats.update(chat.id, { kbIds: next });
    else setPendingKbs(next);
  };

  const send = async () => {
    const value = text.trim();
    if ((!value && !files.length && !images.length) || busy) return;
    if (engine?.status !== "ready") {
      toast(engine?.status === "loading" ? t("Model is still loading…") : t("Load a model first (top right)."), "error");
      return;
    }
    setText("");
    const imgs = images.filter(Boolean);
    const fls = files;
    setImages([]);
    setFiles([]);
    await sendMessage(chat?.id ?? null, value, { images: imgs, files: fls }, undefined, chat ? {} : { web: pendingWeb, pc: pendingPc, kbIds: pendingKbs, thinking: pendingThink ?? settings.thinking });
  };

  const toggleMic = async () => {
    if (rec === "rec") {
      setRec("busy");
      try {
        const said = await stopAndTranscribe();
        setText((x) => (x ? x + " " : "") + said);
        ta.current?.focus();
      } catch (e) {
        toast(String(e), "error");
      } finally {
        setRec("off");
      }
    } else if (rec === "off") {
      if (!settings.asrModel) {
        toast(t("Install speech recognition in Models → Add-ons first."), "error");
        return;
      }
      try {
        await startRecording();
        setRec("rec");
        useStore.getState().ensureAux("asr").catch(() => {});
      } catch (e) {
        toast(String(e), "error");
      }
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (slashList.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIdx((i) => (i + 1) % slashList.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIdx((i) => (i - 1 + slashList.length) % slashList.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        setText(slashList[Math.min(slashIdx, slashList.length - 1)].text);
        setSlashIdx(0);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && settings.sendOnEnter && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    } else if (e.key === "Enter" && e.ctrlKey) {
      e.preventDefault();
      send();
    }
  };

  const ctxUsed = useLiveQuery(async () => {
    if (!chat?.leafId) return 0;
    const m = await db.messages.get(chat.leafId);
    return m?.stats ? (m.stats.promptTokens ?? 0) + (m.stats.tokens ?? 0) : 0;
  }, [chat?.leafId, generating]);
  const nCtx = engine?.nCtx ?? 0;
  const draftTokens = Math.round((text.length + files.reduce((a, f) => a + f.chars, 0)) / 3.6);

  return (
    <div
      className={`composer-wrap ${drag ? "drag" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
      }}
    >
      <PcApproval />
      <div className="composer panel vt-composer">
        {slashList.length > 0 && (
          <div className="slash-menu panel">
            {slashList.map((p, i) => (
              <button key={p.id} className={i === slashIdx ? "on" : ""} onMouseEnter={() => setSlashIdx(i)} onClick={() => (setText(p.text), ta.current?.focus())}>
                <b>/{p.trigger}</b> <span className="muted">{p.title}</span>
              </button>
            ))}
          </div>
        )}
        {(images.length > 0 || files.length > 0) && (
          <div className="attachments">
            {images.map((src, i) => (
              <div key={i} className="att-img">
                {src ? <img src={src} /> : <Loader2 className="spin" size={16} />}
                <button onClick={() => setImages((x) => x.filter((_, j) => j !== i))}>
                  <X size={11} />
                </button>
              </div>
            ))}
            {files.map((f, i) => (
              <div key={i} className="file-chip big">
                <FileText size={14} />
                <span className="ellipsis">{f.name}</span>
                <span className="muted small">~{Math.round(f.chars / 3.6 / 100) / 10}k tok</span>
                <button className="icon-btn tiny" onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}>
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={rec === "rec" ? t("Listening… click the mic again to stop") : home ? t("Ask anything…") : t("Message NiceAI…")}
          onChange={(e) => (setText(e.target.value), setSlashIdx(0))}
          onKeyDown={onKey}
          onPaste={(e) => {
            const items = Array.from(e.clipboardData.files);
            if (items.length) {
              e.preventDefault();
              addFiles(items);
            }
          }}
        />
        <div className="composer-bar">
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => e.target.files && (addFiles(e.target.files), (e.target.value = ""))} />
          <button className="chip-btn" title={t("Attach files or images")} onClick={() => fileInput.current?.click()}>
            {busy ? <Loader2 size={15} className="spin" /> : <Paperclip size={15} />}
          </button>
          <button className={`chip-btn ${thinking ? "on" : ""}`} title={t("Thinking mode: reasons before answering (slower, smarter)")} onClick={() => setThink(!thinking)}>
            <Brain size={15} /> <span>{t("Think")}</span>
          </button>
          <button className={`chip-btn ${web ? "on" : ""}`} title={t("Let the AI search the web")} onClick={() => setWeb(!web)}>
            <Globe size={15} /> <span>{t("Web")}</span>
          </button>
          <button className={`chip-btn ${pc ? "on" : ""}`} title={t("Let the AI use your PC (asks for permission)")} onClick={() => setPc(!pc)}>
            <Monitor size={15} /> <span>PC</span>
          </button>
          <div className="kb-wrap" ref={kbRef}>
            <button className={`chip-btn ${kbIds.length ? "on" : ""}`} title={t("Use your documents")} onClick={() => setKbOpen(!kbOpen)}>
              <BookOpen size={15} /> <span>{kbIds.length ? `${t("Docs")} · ${kbIds.length}` : t("Docs")}</span>
            </button>
            {kbOpen && (
              <div className="menu panel up">
                {kbs.length === 0 && <div className="muted small pad">{t("No knowledge bases yet – create one in Knowledge.")}</div>}
                {kbs.map((k) => (
                  <button key={k.id} onClick={() => toggleKb(k.id)}>
                    <Toggle value={kbIds.includes(k.id)} onChange={() => toggleKb(k.id)} /> {k.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="grow" />
          {nCtx > 0 && (
            <span className="ctx-meter" title={t("Context used")}>
              <span className={`ctx-bar ${((ctxUsed ?? 0) + draftTokens) / nCtx > 0.85 ? "high" : ""}`}>
                <span style={{ width: `${Math.min(100, (((ctxUsed ?? 0) + draftTokens) / nCtx) * 100)}%` }} />
              </span>
              {(((ctxUsed ?? 0) + draftTokens) / 1000).toFixed(1)}k / {(nCtx / 1000).toFixed(0)}k
            </span>
          )}
          <button className={`chip-btn mic ${rec}`} title={t("Speak (speech to text)")} onClick={toggleMic} onContextMenu={(e) => (e.preventDefault(), cancelRecording(), setRec("off"))}>
            {rec === "busy" ? <Loader2 size={15} className="spin" /> : rec === "rec" ? <MicOff size={15} /> : <Mic size={15} />}
          </button>
          {generating ? (
            <button key="stop" className="send stop" title={t("Stop (Esc)")} onClick={() => chat && (stopGeneration(chat.id), stopSpeaking())}>
              <Square size={11} fill="currentColor" />
            </button>
          ) : (
            <button key="send" className="send" disabled={!text.trim() && !files.length && !images.length} onClick={send} title={t("Send (Enter)")}>
              <ArrowUp size={17} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
