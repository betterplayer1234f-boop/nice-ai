import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { open, save } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import {
  FolderOpen, Folder, FolderPlus, FileText, ChevronRight, GitBranch, Search, Files, X, Pin, PinOff, Play, Square, Check, Ban, Terminal as TermIcon,
  RefreshCw, Brain, Bot, MessageSquare, Plus, Loader2, AlertTriangle, ChevronDown, Bug, MessageSquareCode, FlaskConical, Gauge,
  Upload, GitCommit, Save, Circle, PanelLeft, Image as ImageIcon, Monitor, ArrowUp, PenLine,
  Globe, Server, ShieldCheck, ListChecks, Coins, Workflow, ScanSearch, Power, Paperclip, Users, Code2, PanelRight, Cpu, FileCode2, Layers, ShieldAlert, History, Undo2, Map as MapIcon, Hourglass, BookMarked, Pencil,
  Copy, ClipboardPaste, Trash2, RotateCw, MessageSquarePlus,
} from "lucide-react";
import {
  useCode, fsApi, git, openFile, openProject, closeTab, newSession, stopAgent, decide, rerunCommand, quickAction, aiCommitMessage,
  loadCodePrefs, saveCodePrefs, openDiffTab, rel, loadWorkflows, saveCustomWorkflow, deleteCustomWorkflow, runWorkflow, stopBackground,
  serverUrl, runInput, queueMessage, answerQuestion, reviewPlan, rewind, listSessions, openSession, renameSession, deleteSession, sessionMarkdown,
  type FsEntry, type Item, type TaskStats, type SessionInfo,
} from "../lib/code";
import { BUILTIN_COMMANDS, MEMORY_FILE, allowedPrefixes, commandPrefix, customCommands, promptHistory, removeAllowed, type SlashCommand } from "../lib/harness";
import { api as appApi } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { db } from "../lib/db";
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { CodeEditor, currentText, forgetEditorState } from "../components/code/Editor";
import { TerminalPanel, type TerminalHandle } from "../components/code/Terminal";
import { GitDiffView, TextDiff } from "../components/code/Diff";
import { ModelPill } from "../components/Chat";
import { Markdown } from "../components/Markdown";
import { askConfirm, askText } from "../components/dialogs";
import { ThinkBox } from "../components/ThinkBox";
import { ActivityStatus, Glide, SegBox, Select, type ActivityKind } from "../components/ui";
import { PcApproval } from "../components/PcApproval";
import { imageToDataUrl } from "../lib/files";

export function CodePage() {
  const root = useCode((s) => s.root);
  const terminal = useCode((s) => s.terminal);
  const [left, setLeft] = useState<"files" | "git" | "search">("files");
  const [recent, setRecent] = useState<string[]>([]);
  // Editor mode: files/search/git sidebar; Agent mode: coding chats & projects sidebar
  const [showLeft, setShowLeft] = useState(() => localStorage.getItem("niceai-code-left") !== "0");
  const [showAgentLeft, setShowAgentLeft] = useState(() => localStorage.getItem("niceai-code-agent-left") !== "0");
  // "conversation" view (default): the agent in the middle + sessions/projects on left + session panel on right;
  // "editor" view: files, editor, agent side by side
  const [focus, setFocus] = useState(() => localStorage.getItem("niceai-code-view") !== "editor");
  const [showSession, setShowSession] = useState(() => localStorage.getItem("niceai-code-session") !== "0");
  const [asWidth, setAsWidth] = useState(() => Number(localStorage.getItem("niceai-code-aswidth")) || 560);
  useEffect(() => {
    try {
      localStorage.setItem("niceai-code-left", showLeft ? "1" : "0");
      localStorage.setItem("niceai-code-agent-left", showAgentLeft ? "1" : "0");
      localStorage.setItem("niceai-code-aswidth", String(asWidth));
      localStorage.setItem("niceai-code-view", focus ? "conversation" : "editor");
      localStorage.setItem("niceai-code-session", showSession ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [showLeft, showAgentLeft, asWidth, focus, showSession]);

  // clicking a changed file (session panel / diff) switches to the editor
  useEffect(() => {
    const h = () => setFocus(false);
    window.addEventListener("niceai-open-editor", h);
    return () => window.removeEventListener("niceai-open-editor", h);
  }, []);

  useEffect(() => {
    const p = loadCodePrefs();
    setRecent(p.recent);
    useCode.setState({ mode: p.mode as "ask" | "agent", thinking: p.thinking });
    if (!useCode.getState().root && p.root) openProject(p.root);
  }, []);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "`") {
        e.preventDefault();
        useCode.setState((s) => ({ terminal: !s.terminal }));
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  const pick = async () => {
    const d = await open({ directory: true });
    if (typeof d === "string") {
      await openProject(d);
      setRecent(loadCodePrefs().recent);
    }
  };

  if (!root) {
    return (
      <div className="code-empty">
        <h2>{t("Code")}</h2>
        <p className="muted">{t("Open a project folder. The assistant can read your files, suggest changes you approve, and run builds and tests.")}</p>
        <button className="btn primary" onClick={pick}>
          <FolderOpen size={15} /> {t("Open folder…")}
        </button>
        {recent.length > 0 && (
          <div className="recent">
            <div className="muted small">{t("Recent")}</div>
            {recent.map((r) => (
              <button key={r} className="list-row" onClick={() => openProject(r)}>
                <Folder size={14} /> <b>{r.split("/").pop()}</b> <span className="muted small ellipsis">{r}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  const leftOpen = focus ? showAgentLeft : showLeft;

  return (
    <div className="code">
      <div className="code-bar">
        <button
          className={`icon-btn ${leftOpen ? "on" : ""}`}
          title={focus ? t("Show/hide chats & projects") : t("Show/hide files")}
          onClick={() => (focus ? setShowAgentLeft(!showAgentLeft) : setShowLeft(!showLeft))}
        >
          <PanelLeft size={15} />
        </button>
        <button className="btn small ghost" onClick={pick} title={root}>
          <FolderOpen size={14} /> {root.split("/").pop()}
        </button>
        <span className="muted small ellipsis">{root}</span>
        <span className="grow" />
        <ModelPill />
        <button className={`icon-btn ${terminal ? "on" : ""}`} title={`${t("Terminal")} (Ctrl+\`)`} onClick={() => useCode.setState({ terminal: !terminal })}>
          <TermIcon size={15} />
        </button>
        <SegBox className="view-seg">
          <button className={focus ? "on" : ""} title={t("Conversation: the agent in the middle")} onClick={() => setFocus(true)}>
            <MessageSquare size={13} /> {t("Agent")}
          </button>
          <button className={!focus ? "on" : ""} title={t("Editor: files, code and the agent side by side")} onClick={() => setFocus(false)}>
            <Code2 size={13} /> {t("Editor")}
          </button>
        </SegBox>
        {focus && (
          <button className={`icon-btn ${showSession ? "on" : ""}`} title={t("Session panel")} onClick={() => setShowSession(!showSession)}>
            <PanelRight size={15} />
          </button>
        )}
      </div>
      <div className="code-main">
        {focus && showAgentLeft && <AgentSidebar root={root} recent={recent} onPick={pick} onRecentChange={setRecent} />}
        {!focus && showLeft && (
          <div className="code-left">
            <Glide className="left-tabs">
              <button className={left === "files" ? "on" : ""} onClick={() => setLeft("files")} title={t("Files")}>
                <Files size={15} />
              </button>
              <button className={left === "search" ? "on" : ""} onClick={() => setLeft("search")} title={t("Search")}>
                <Search size={15} />
              </button>
              <button className={left === "git" ? "on" : ""} onClick={() => setLeft("git")} title="Git">
                <GitBranch size={15} />
              </button>
            </Glide>
            <div className="left-body">
              {left === "files" && <FileTree root={root} />}
              {left === "search" && <SearchPanel root={root} />}
              {left === "git" && <GitPanel root={root} />}
            </div>
          </div>
        )}
        {!focus && (
          <div className="code-center">
            <EditorArea root={root} />
            {terminal && <TermDock root={root} />}
          </div>
        )}
        {!focus && (
          <div
            className="splitter"
            title={t("Drag to resize")}
            onMouseDown={(e) => {
              e.preventDefault();
              const move = (ev: MouseEvent) => setAsWidth(Math.max(360, Math.min(window.innerWidth - 420, window.innerWidth - ev.clientX)));
              const up = () => {
                window.removeEventListener("mousemove", move);
                window.removeEventListener("mouseup", up);
                document.body.classList.remove("resizing");
              };
              document.body.classList.add("resizing");
              window.addEventListener("mousemove", move);
              window.addEventListener("mouseup", up);
            }}
            onDoubleClick={() => setAsWidth(560)}
          />
        )}
        {focus ? (
          <div className="code-agent-col">
            <AssistantPanel centered />
            {terminal && <TermDock root={root} />}
          </div>
        ) : (
          <AssistantPanel width={asWidth} />
        )}
        {focus && showSession && <SessionPanel root={root} onPick={pick} />}
      </div>
    </div>
  );
}

/* ---------------- Terminal dock (Editor & Agent modes) ---------------- */

function TermDock({ root }: { root: string }) {
  const termRef = useRef<TerminalHandle>(null);
  return (
    <div className="term-wrap">
      <div className="term-head">
        <TermIcon size={13} /> {t("Terminal")}
        <span className="grow" />
        <button className="icon-btn tiny" title={`${t("Copy")} (Ctrl+Shift+C)`} onClick={() => termRef.current?.copy()}>
          <Copy size={12} />
        </button>
        <button className="icon-btn tiny" title={`${t("Paste")} (Ctrl+Shift+V)`} onClick={() => termRef.current?.paste()}>
          <ClipboardPaste size={12} />
        </button>
        <button className="icon-btn tiny" title={t("Restart")} onClick={() => termRef.current?.restart()}>
          <RotateCw size={12} />
        </button>
        <button className="icon-btn tiny" title={t("Close")} onClick={() => useCode.setState({ terminal: false })}>
          <X size={13} />
        </button>
      </div>
      <TerminalPanel ref={termRef} cwd={root} />
    </div>
  );
}

/* ---------------- Agent mode left sidebar (Chats & Projects) ---------------- */

function AgentSidebar({
  root,
  recent,
  onPick,
  onRecentChange,
}: {
  root: string;
  recent: string[];
  onPick: () => void;
  onRecentChange: (r: string[]) => void;
}) {
  const sessionId = useCode((s) => s.sessionId);
  const [q, setQ] = useState("");
  const allSessions = useLiveQuery(() => db.codeSessions.orderBy("updatedAt").reverse().toArray(), []) ?? [];

  const projects = useMemo(() => {
    const set = new Set<string>([root, ...recent]);
    for (const s of allSessions) if (s.root) set.add(s.root);
    return [...set];
  }, [root, recent, allSessions]);

  const countFor = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of allSessions) {
      if (s.root) map.set(s.root, (map.get(s.root) ?? 0) + 1);
    }
    return map;
  }, [allSessions]);

  const sessions = useMemo(() => {
    const list = allSessions.filter((s) => s.root === root);
    const ql = q.trim().toLowerCase();
    return ql ? list.filter((s) => (s.title || "").toLowerCase().includes(ql)) : list;
  }, [allSessions, root, q]);

  const ago = (ms: number) => {
    const m = Math.round((Date.now() - ms) / 60000);
    return m < 1 ? t("now") : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
  };

  const removeRecent = (p: string) => {
    const next = loadCodePrefs().recent.filter((x) => x !== p);
    saveCodePrefs({ recent: next });
    onRecentChange(next);
  };

  return (
    <aside className="code-left agent-side">
      <div className="agent-side-top">
        <button className="btn new-chat" onClick={() => newSession()}>
          <MessageSquarePlus size={14} /> {t("New session")}
        </button>
      </div>

      <div className="agent-sec">
        <div className="agent-sec-head">
          <span>{t("Projects")}</span>
          <span className="grow" />
          <button className="icon-btn tiny" title={t("Open folder…")} onClick={onPick}>
            <FolderPlus size={13} />
          </button>
        </div>
        <div className="agent-proj-list">
          {projects.map((p) => {
            const active = p === root;
            const cnt = countFor.get(p) ?? 0;
            return (
              <div
                key={p}
                className={`chat-row agent-proj-row ${active ? "on" : ""}`}
                title={p}
                onClick={() => {
                  if (!active) openProject(p).then(() => onRecentChange(loadCodePrefs().recent));
                }}
              >
                <Folder size={13} className={active ? "accent-ic" : "muted"} />
                <span className="ellipsis">{p.split("/").pop() || p}</span>
                {cnt > 0 && <span className="muted small mono">{cnt}</span>}
                {!active && (
                  <button
                    className="icon-btn tiny hover-only"
                    title={t("Remove from recent")}
                    onClick={(e) => {
                      e.stopPropagation();
                      removeRecent(p);
                    }}
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="agent-sec agent-chats-sec">
        <div className="agent-sec-head">
          <span>{t("Chats")}</span>
          <span className="muted small mono">{sessions.length}</span>
        </div>
        {allSessions.some((s) => s.root === root) && (
          <div className="side-search agent-search">
            <Search size={13} />
            <input placeholder={t("Search chats…")} value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        )}
        <div className="agent-sess-list">
          {sessions.map((s) => {
            const active = s.id === sessionId;
            const title = s.title || t("Untitled");
            return (
              <div key={s.id} className={`chat-row ${active ? "on" : ""}`} title={title} onClick={() => openSession(s.id)}>
                <MessageSquare size={13} className={active ? "accent-ic" : "muted"} />
                <span className="ellipsis">{title}</span>
                <span className="muted small mono agent-ago">{ago(s.updatedAt)}</span>
                <button
                  className="icon-btn tiny hover-only"
                  title={t("Rename")}
                  onClick={async (e) => {
                    e.stopPropagation();
                    const v = await askText(t("Session name"), title);
                    if (v?.trim()) await renameSession(s.id, v);
                  }}
                >
                  <Pencil size={11} />
                </button>
                <button
                  className="icon-btn tiny hover-only"
                  title={t("Delete")}
                  onClick={async (e) => {
                    e.stopPropagation();
                    if (await askConfirm(`${t("Delete session")} "${title}"?`)) await deleteSession(s.id);
                  }}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            );
          })}
          {sessions.length === 0 && <div className="muted small pad">{q.trim() ? t("Nothing found") : t("No saved sessions yet")}</div>}
        </div>
      </div>
    </aside>
  );
}

/* ---------------- Session panel (right) ---------------- */

function SessionSection({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="sp-sec">
      <div className="sp-title">
        {title}
        <span className="grow" />
        {right}
      </div>
      {children}
    </section>
  );
}

function SessionPanel({ root, onPick }: { root: string; onPick: () => void }) {
  const items = useCode((s) => s.items);
  const stats = useCode((s) => s.taskStats);
  const engine = useStore((s) => s.engines.chat);
  const [branch, setBranch] = useState("");
  const [procs, setProcs] = useState<{ name: string; command: string; running: boolean; exit_code: number | null; secs: number }[]>([]);
  const [browser, setBrowser] = useState(false);
  const gitTick = useCode((s) => s.gitTick);
  const memoryFiles = useCode((s) => s.memoryFiles);
  const [allowed, setAllowed] = useState<string[]>(() => allowedPrefixes(root));
  useEffect(() => setAllowed(allowedPrefixes(root)), [root, items.length]);

  useEffect(() => {
    git(root, "rev-parse", "--abbrev-ref", "HEAD").then((r) => setBranch(r.code === 0 ? r.output.trim() : "")).catch(() => setBranch(""));
  }, [root, gitTick]);
  useEffect(() => {
    let live = true;
    const poll = async () => {
      const p = await invoke<typeof procs>("proc_list").catch(() => []);
      const b = await invoke<{ running: boolean }>("browser_status").catch(() => ({ running: false }));
      if (live) (setProcs(p ?? []), setBrowser(!!b?.running));
    };
    poll();
    const i = setInterval(poll, 3000);
    return () => ((live = false), clearInterval(i));
  }, []);

  // files the agent changed in this session (newest first)
  const outputs = useMemo(() => {
    const seen = new Map<string, boolean>();
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "tool" && it.diff && it.status === "accepted" && !seen.has(it.diff.path)) seen.set(it.diff.path, it.diff.isNew);
    }
    return [...seen.entries()];
  }, [items]);

  const nCtx = engine?.nCtx ?? 0;
  const used = stats?.lastIn ?? 0;
  const pct = nCtx ? Math.min(100, Math.round((used / nCtx) * 100)) : 0;

  return (
    <aside className="session-panel">
      <SessionSection title={t("Project")}>
        <button className="sp-row" onClick={onPick} title={root}>
          <Folder size={14} />
          <span className="ellipsis">{root.split("/").pop()}</span>
          {branch && (
            <span className="sp-meta">
              <GitBranch size={11} /> {branch}
            </span>
          )}
        </button>
        <div className="sp-row static">
          <Cpu size={14} />
          <span className="ellipsis">{engine?.model ? engine.model.split("/").pop()?.replace(/-0000\d-of-0000\d|\.gguf$/g, "") : t("No model loaded")}</span>
        </div>
      </SessionSection>
      <SessionSection title={t("Memory")}>
        {memoryFiles.length ? (
          memoryFiles.map((f) => (
            <button key={f} className="sp-row" title={t("Project instructions the agent always reads")} onClick={() => (window.dispatchEvent(new Event("niceai-open-editor")), openFile(f))}>
              <BookMarked size={14} />
              <span className="ellipsis">{f}</span>
            </button>
          ))
        ) : (
          <button className="sp-row" onClick={() => runInput("/init")}>
            <BookMarked size={14} />
            <span className="ellipsis">{t("Create")} {MEMORY_FILE} (/init)</span>
          </button>
        )}
        {allowed.length > 0 && (
          <div className="sp-allowed">
            <span className="muted small">{t("Always allowed")}:</span>
            {allowed.map((a) => (
              <span key={a} className="tag mono">
                {a}
                <button title={t("Ask again for this")} onClick={() => (removeAllowed(root, a), setAllowed(allowedPrefixes(root)))}>
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
      </SessionSection>
      <SessionSection title={t("Context")} right={nCtx ? <span className="sp-meta">{pct}%</span> : null}>
        <div className="sp-ctx" title={`${used.toLocaleString()} / ${nCtx.toLocaleString()} ${t("tokens")}`}>
          <span style={{ width: `${pct}%` }} className={pct > 85 ? "high" : ""} />
        </div>
        {stats && stats.steps > 0 && (
          <div className="sp-usage">
            <div>
              <b>{fmtTok(stats.inTok + stats.outTok)}</b> <span>{t("tokens")}</span>
            </div>
            <div>
              <b>{tpsOf(stats).toFixed(0)}</b> <span>tok/s</span>
            </div>
            <div title={stats.priceLabel}>
              <b>{fmtCost(stats.cost)}</b> <span>{t("as API")}</span>
            </div>
          </div>
        )}
      </SessionSection>
      <SessionSection title={t("Outputs")} right={outputs.length ? <span className="sp-meta">{outputs.length}</span> : null}>
        {outputs.length === 0 && <div className="sp-empty">{t("Files the agent changes show up here.")}</div>}
        {outputs.slice(0, 12).map(([path, isNew]) => (
          <button
            key={path}
            className="sp-row"
            title={path}
            onClick={() => (window.dispatchEvent(new Event("niceai-open-editor")), openFile(path))}
          >
            <FileCode2 size={14} />
            <span className="ellipsis">{path.split("/").pop()}</span>
            {isNew && <span className="sp-meta">{t("new")}</span>}
          </button>
        ))}
      </SessionSection>
      <SessionSection title={t("Servers")}>
        {procs.length === 0 && !browser && <div className="sp-empty">{t("Dev servers and the hidden browser show up here while they run.")}</div>}
        {procs.map((p) => (
          <div key={p.name} className="sp-row static" title={p.command}>
            <Server size={14} />
            <span className="ellipsis">{p.name}</span>
            <span className="sp-meta">{serverUrl(p.name)?.replace(/^https?:\/\//, "") ?? (p.running ? t("running") : `exit ${p.exit_code ?? "?"}`)}</span>
            <button className="icon-btn tiny" title={t("Stop")} onClick={() => invoke("proc_stop", { name: p.name }).catch(() => {})}>
              <Square size={10} fill="currentColor" />
            </button>
          </div>
        ))}
        {browser && (
          <div className="sp-row static">
            <Globe size={14} />
            <span className="ellipsis">{t("Hidden browser")}</span>
            <button className="icon-btn tiny" title={t("Close")} onClick={() => invoke("browser_close").catch(() => {})}>
              <Square size={10} fill="currentColor" />
            </button>
          </div>
        )}
      </SessionSection>
    </aside>
  );
}

/* ---------------- File tree ---------------- */

const HIDDEN = new Set([".git", "node_modules", "target", "__pycache__", ".venv", ".cache", ".idea", ".mypy_cache"]);

function FileTree({ root }: { root: string }) {
  const tick = useCode((s) => s.treeTick);
  return (
    <div className="tree">
      <Dir root={root} path={root} depth={0} tick={tick} open />
    </div>
  );
}

const Dir = memo(function Dir({ root, path, depth, tick, open: initOpen }: { root: string; path: string; depth: number; tick: number; open?: boolean }) {
  const [open, setOpen] = useState(!!initOpen);
  const [items, setItems] = useState<FsEntry[] | null>(null);
  useEffect(() => {
    if (open) fsApi.list(path).then(setItems).catch(() => setItems([]));
  }, [open, path, tick]);
  const name = path === root ? root.split("/").pop() : path.split("/").pop();
  return (
    <div>
      {depth > 0 && (
        <button className="tree-row" style={{ paddingLeft: 6 + (depth - 1) * 13 }} onClick={() => setOpen(!open)}>
          <ChevronRight size={12} className={`chev ${open ? "open" : ""}`} />
          <Folder size={13} className="muted" />
          <span className="ellipsis">{name}</span>
        </button>
      )}
      {open &&
        items
          ?.filter((e) => !HIDDEN.has(e.name))
          .map((e) =>
            e.dir ? (
              <Dir key={e.path} root={root} path={e.path} depth={depth + 1} tick={tick} />
            ) : (
              <FileRow key={e.path} root={root} entry={e} depth={depth + 1} />
            ),
          )}
    </div>
  );
});

function FileRow({ root, entry, depth }: { root: string; entry: FsEntry; depth: number }) {
  const r = rel(root, entry.path);
  const active = useCode((s) => s.active === r);
  const pinned = useCode((s) => s.pinned.includes(r));
  return (
    <div className={`tree-row ${active ? "on" : ""}`} style={{ paddingLeft: 6 + (depth - 1) * 13 + 15 }} onClick={() => openFile(r)}>
      <FileText size={13} className="muted" />
      <span className={`ellipsis ${entry.name.startsWith(".") ? "muted" : ""}`}>{entry.name}</span>
      <span className="grow" />
      <button
        className={`icon-btn tiny ${pinned ? "on" : "hover-only"}`}
        title={pinned ? t("Unpin from AI context") : t("Pin: the AI always sees this file")}
        onClick={(e) => {
          e.stopPropagation();
          useCode.setState((s) => ({ pinned: pinned ? s.pinned.filter((p) => p !== r) : [...s.pinned, r] }));
        }}
      >
        {pinned ? <PinOff size={11} /> : <Pin size={11} />}
      </button>
    </div>
  );
}

/* ---------------- Search ---------------- */

function SearchPanel({ root }: { root: string }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ path: string; line: number; text: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!q.trim()) return;
    setBusy(true);
    setHits(await fsApi.search(root, q, 200).catch(() => []));
    setBusy(false);
  };
  return (
    <div className="search-panel">
      <div className="side-search">
        <Search size={13} />
        <input autoFocus placeholder={t("Search in files…")} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && run()} />
        {busy && <Loader2 size={13} className="spin" />}
      </div>
      <div className="hits">
        {hits?.length === 0 && <div className="muted small pad">{t("Nothing found")}</div>}
        {hits?.map((h, i) => (
          <button key={i} className="hit-row" onClick={() => openFile(h.path, h.line)}>
            <span className="small">
              <b>{h.path.split("/").pop()}</b> <span className="muted">:{h.line}</span>
            </span>
            <span className="mono small muted ellipsis">{h.text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------------- Git ---------------- */

interface GitFile {
  x: string;
  y: string;
  path: string;
}

function GitPanel({ root }: { root: string }) {
  const tick = useCode((s) => s.gitTick);
  const toast = useStore((s) => s.toast);
  const [isRepo, setIsRepo] = useState<boolean | null>(null);
  const [branch, setBranch] = useState("");
  const [files, setFiles] = useState<GitFile[]>([]);
  const [log, setLog] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const r = await git(root, "rev-parse", "--is-inside-work-tree").catch(() => null);
    if (!r || r.code !== 0) {
      setIsRepo(false);
      return;
    }
    setIsRepo(true);
    const st = await git(root, "status", "--porcelain=v1", "-b", "-uall");
    const lines = st.output.split("\n").filter(Boolean);
    setBranch(lines[0]?.startsWith("##") ? lines[0].slice(3) : "");
    setFiles(lines.filter((l) => !l.startsWith("##")).map((l) => ({ x: l[0], y: l[1], path: l.slice(3).replace(/^"|"$/g, "").split(" -> ").pop()! })));
    const lg = await git(root, "log", "--oneline", "-8");
    setLog(lg.code === 0 ? lg.output.split("\n").filter(Boolean) : []);
  }, [root]);

  useEffect(() => {
    refresh();
  }, [refresh, tick]);

  const showDiff = async (f: GitFile) => {
    let d = await git(root, "diff", "HEAD", "--", f.path);
    if (f.x === "?" || !d.output.trim()) d = await fsApi.prog(root, "git", ["diff", "--no-index", "--", "/dev/null", f.path]);
    if (!d.output.trim()) d = await git(root, "diff", "--", f.path);
    openDiffTab(f.path, d.output || "(no diff)");
  };

  const act = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      toast(String((e as Error).message ?? e), "error");
    }
    setBusy(null);
    refresh();
  };

  if (isRepo === null) return <div className="pad"><Loader2 size={14} className="spin" /></div>;
  if (!isRepo)
    return (
      <div className="pad col gap">
        <span className="muted small">{t("This folder is not a git repository.")}</span>
        <button className="btn small" onClick={() => act("init", async () => void (await git(root, "init")))}>
          <GitBranch size={13} /> {t("Initialize git")}
        </button>
      </div>
    );

  const staged = files.filter((f) => f.x !== " " && f.x !== "?");
  return (
    <div className="git-panel">
      <div className="git-head">
        <GitBranch size={13} /> <span className="ellipsis small">{branch}</span>
        <span className="grow" />
        <button className="icon-btn tiny" title={t("Refresh")} onClick={refresh}>
          <RefreshCw size={12} />
        </button>
      </div>
      <div className="git-files">
        {files.length === 0 && <div className="muted small pad">{t("No changes")}</div>}
        {files.map((f) => (
          <button key={f.path} className="git-file" onClick={() => showDiff(f)} title={f.path}>
            <span className={`gstat g-${f.x === "?" ? "new" : f.x === "D" || f.y === "D" ? "del" : f.x === "A" ? "new" : "mod"}`}>
              {f.x === "?" ? "U" : (f.x.trim() || f.y.trim())}
            </span>
            <span className="ellipsis small">{f.path.split("/").pop()}</span>
            <span className="muted small ellipsis">{f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
          </button>
        ))}
      </div>
      {files.length > 0 && (
        <div className="commit-box">
          <textarea className="input small" rows={4} placeholder={t("Commit message")} value={msg} onChange={(e) => setMsg(e.target.value)} />
          <div className="row gap wrap">
            <button
              className="btn small"
              disabled={!!busy}
              onClick={() =>
                act("ai", async () => {
                  const m = await aiCommitMessage(root, (t) => setMsg(t));
                  setMsg(m);
                })
              }
            >
              {busy === "ai" ? <Loader2 size={12} className="spin" /> : <PenLine size={12} />} {t("Write message")}
            </button>
            <button
              className="btn small primary"
              disabled={!msg.trim() || !!busy}
              onClick={() =>
                act("commit", async () => {
                  if (!staged.length) await git(root, "add", "-A");
                  const r = await git(root, "commit", "-m", msg.trim());
                  if (r.code !== 0) throw new Error(r.output);
                  setMsg("");
                  toast(t("Committed") + " ✓", "success");
                })
              }
            >
              <GitCommit size={12} /> {staged.length ? t("Commit staged") : t("Commit all")}
            </button>
          </div>
        </div>
      )}
      <div className="row gap git-actions">
        <button className="btn small ghost" disabled={!!busy} onClick={() => act("stage", async () => void (await git(root, "add", "-A")))}>
          {t("Stage all")}
        </button>
        <button
          className="btn small ghost"
          disabled={!!busy}
          onClick={() =>
            act("push", async () => {
              const r = await git(root, "push");
              if (r.code !== 0) throw new Error(r.output);
              toast(t("Pushed") + " ✓", "success");
            })
          }
        >
          {busy === "push" ? <Loader2 size={12} className="spin" /> : <Upload size={12} />} Push
        </button>
      </div>
      {log.length > 0 && (
        <div className="git-log">
          <div className="muted small">{t("Recent commits")}</div>
          {log.map((l) => (
            <div key={l} className="small ellipsis" title={l}>
              <span className="mono muted">{l.slice(0, 7)}</span> {l.slice(8)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Editor area ---------------- */

function EditorArea({ root }: { root: string }) {
  const tabs = useCode((s) => s.tabs);
  const active = useCode((s) => s.active);
  const hasSel = useCode((s) => !!s.selection?.text.trim());
  const running = useCode((s) => s.running);
  const toast = useStore((s) => s.toast);
  const tab = tabs.find((x) => x.path === active);

  const save = useCallback(
    async (path: string, text: string) => {
      try {
        await fsApi.write(root, path, text);
        useCode.setState((s) => ({ tabs: s.tabs.map((x) => (x.path === path && x.kind === "file" ? { ...x, content: text, dirty: false } : x)), gitTick: Date.now() }));
      } catch (e) {
        toast(String(e), "error");
      }
    },
    [root, toast],
  );

  const close = async (p: string) => {
    const tb = tabs.find((x) => x.path === p);
    if (tb?.dirty && !(await askConfirm(t("Close without saving?")))) return;
    forgetEditorState(p);
    closeTab(p);
  };

  return (
    <div className="editor-area">
      <div className="editor-tabs">
        {tabs.map((x) => (
          <div key={x.path} className={`etab ${x.path === active ? "on" : ""}`} onClick={() => useCode.setState({ active: x.path })} onAuxClick={(e) => e.button === 1 && close(x.path)}>
            {x.kind === "diff" ? <GitBranch size={12} /> : <FileText size={12} />}
            <span className="ellipsis">{x.path.replace(/^diff:/, "").split("/").pop()}</span>
            {x.dirty && <Circle size={8} fill="currentColor" className="dirty" />}
            <button className="icon-btn tiny" onClick={(e) => (e.stopPropagation(), close(x.path))}>
              <X size={11} />
            </button>
          </div>
        ))}
      </div>
      {tab && tab.kind === "file" && (
        <div className="editor-tools">
          <button className={`icon-btn ${tab.dirty ? "on" : ""}`} disabled={!tab.dirty} onClick={() => save(tab.path, currentText(tab.path) ?? tab.content)} title={`${t("Save")} (Ctrl+S)`}>
            <Save size={14} />
          </button>
          <span className="muted small ellipsis">{tab.path}</span>
          <span className="grow" />
          <span className="muted small">{hasSel ? t("Selection:") : t("Whole file:")}</span>
          {(
            [
              ["explain", t("Explain"), MessageSquareCode],
              ["fix", t("Fix"), Bug],
              ["comment", t("Comment"), MessageSquare],
              ["tests", t("Tests"), FlaskConical],
              ["optimize", t("Optimize"), Gauge],
            ] as const
          ).map(([k, label, Icon]) => (
            <button key={k} className="btn small ghost" disabled={running} onClick={() => quickAction(k)}>
              <Icon size={13} /> {label}
            </button>
          ))}

        </div>
      )}
      <div className="editor-body">
        {!tab && <div className="muted editor-placeholder">{t("Open a file from the left. Ctrl+S saves.")}</div>}
        {tab?.kind === "file" && <CodeEditor tab={tab} onSave={save} />}
        {tab?.kind === "diff" && (
          <div className="diff-scroll">
            <GitDiffView text={tab.content} />
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------------- Assistant ---------------- */

/* ---------------- Assistant ---------------- */

const fmtTok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
const fmtCost = (usd: number) => (usd === 0 ? "$0" : usd < 0.001 ? "<$0.001" : usd < 1 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`);
const fmtDur = (ms: number) => (ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);
const tpsOf = (s: TaskStats) => (s.genMs > 0 ? s.outTok / (s.genMs / 1000) : 0);

/** "12.4k tokens · 52 tok/s · ≈ $0.004" — live while the agent works, final at the end of a task. */
function StatsLine({ s, compact }: { s: TaskStats; compact?: boolean }) {
  const tps = tpsOf(s);
  const title = `${t("Input")}: ${s.inTok.toLocaleString()} ${t("tokens")} (${s.cachedTok.toLocaleString()} ${t("reused from cache")})\n${t("Output")}: ${s.outTok.toLocaleString()} ${t("tokens")}\n${s.steps} ${t("steps")} · ${fmtDur(s.ms)}\n${t("API price used")}: ${s.priceLabel}`;
  return (
    <span className={`task-stats ${compact ? "compact" : ""}`} title={title}>
      <Coins size={12} />
      <span>{fmtTok(s.inTok + s.outTok)} tok</span>
      {tps > 0 && <span>· {tps.toFixed(0)} tok/s</span>}
      {!compact && <span>· {fmtDur(s.ms)}</span>}
      <span className="cost">· API ≈ {fmtCost(s.cost)}</span>
      {!compact && <span className="muted">({t("you paid")} $0)</span>}
    </span>
  );
}

function PlanCard() {
  const plan = useCode((s) => s.plan);
  const [open, setOpen] = useState(true);
  if (!plan.length) return null;
  const done = plan.filter((p) => p.done).length;
  return (
    <div className={`plan-card ${open ? "open" : ""}`}>
      <button className="plan-head" onClick={() => setOpen(!open)}>
        <ListChecks size={13} />
        <span>{t("Plan")}</span>
        <span className="plan-progress">
          <span style={{ width: `${(done / plan.length) * 100}%` }} />
        </span>
        <span className="muted small">
          {done}/{plan.length}
        </span>
        <ChevronDown size={12} className={`chev ${open ? "open" : ""}`} />
      </button>
      {open && (
        <ol className="plan-steps">
          {plan.map((p, i) => (
            <li key={i} className={p.done ? "done" : plan.findIndex((x) => !x.done) === i ? "now" : ""}>
              {p.done ? <Check size={12} /> : <Circle size={10} />}
              <span>{p.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const WF_ICONS: Record<string, typeof Bug> = { "fix-errors": Bug, "browser-check": Globe, tests: FlaskConical, review: ScanSearch, tour: MessageSquareCode };

function WorkflowBar({ disabled }: { disabled: boolean }) {
  const [list, setList] = useState(loadWorkflows);
  const add = async () => {
    const label = await askText(t("Name of the workflow (button text)"));
    if (!label?.trim()) return;
    const prompt = await askText(t("What should the AI do? (the instructions it gets)"));
    if (!prompt?.trim()) return;
    saveCustomWorkflow(label, prompt);
    setList(loadWorkflows());
  };
  return (
    <div className="wf-bar">
      {list.map((w) => {
        const Icon = WF_ICONS[w.id] ?? Workflow;
        return (
          <button
            key={w.id}
            className="wf-chip"
            disabled={disabled}
            title={w.prompt + (w.custom ? `\n\n${t("Right-click to delete")}` : "")}
            onClick={() => runWorkflow(w)}
            onContextMenu={async (e) => {
              if (!w.custom) return;
              e.preventDefault();
              if (await askConfirm(`${t("Delete workflow")} "${w.label}"?`)) (deleteCustomWorkflow(w.id), setList(loadWorkflows()));
            }}
          >
            <Icon size={13} /> {t(w.label)}
          </button>
        );
      })}
      <button className="wf-chip add" title={t("Save your own one-click workflow")} onClick={add}>
        <Plus size={13} />
      </button>
    </div>
  );
}

/** Reads, searches, outlines … are "quiet": consecutive ones collapse into one line. */
const isQuiet = (it: Item) =>
  it.kind === "tool" && !it.diff && it.command === undefined && !it.image && it.name !== "run_subagent" && it.name !== "self_check" && it.name !== "compact" && it.name !== "note" && !it.sub && (it.status === "done" || it.status === "error");

type Row = { kind: "item"; it: Item } | { kind: "group"; id: string; items: Extract<Item, { kind: "tool" }>[] };

function groupRows(items: Item[]): Row[] {
  const rows: Row[] = [];
  for (const it of items) {
    const last = rows[rows.length - 1];
    if (isQuiet(it)) {
      if (last?.kind === "group") last.items.push(it as Extract<Item, { kind: "tool" }>);
      else rows.push({ kind: "group", id: it.id, items: [it as Extract<Item, { kind: "tool" }>] });
    } else rows.push({ kind: "item", it });
  }
  // a single quiet step stays a normal row
  return rows.map((r) => (r.kind === "group" && r.items.length === 1 ? { kind: "item", it: r.items[0] } : r));
}

/** "Read 3 files, searched 2 times, looked at a page ›" */
function StepGroup({ items }: { items: Extract<Item, { kind: "tool" }>[] }) {
  const [open, setOpen] = useState(false);
  const count = (pred: (n: string) => boolean) => items.filter((i) => pred(i.name)).length;
  const parts: string[] = [];
  const reads = count((n) => n === "read_file" || n === "file_outline");
  const lists = count((n) => n === "list_files" || n === "find_files");
  const search = count((n) => n === "search_code" || n === "web_search");
  const browse = count((n) => n.startsWith("browser_") || n === "fetch_url");
  const other = items.length - reads - lists - search - browse;
  if (reads) parts.push(`${t("read")} ${reads} ${reads === 1 ? t("file") : t("files")}`);
  if (lists) parts.push(`${t("listed")} ${lists} ${lists === 1 ? t("folder") : t("folders")}`);
  if (search) parts.push(`${t("searched")} ${search}×`);
  if (browse) parts.push(`${browse} ${t("browser steps")}`);
  if (other) parts.push(`${other} ${t("more")}`);
  const errors = items.filter((i) => i.status === "error").length;
  const text = parts.join(", ");
  return (
    <div className="step-group">
      <button className="sg-head" onClick={() => setOpen(!open)}>
        <span>{text.charAt(0).toUpperCase() + text.slice(1)}</span>
        {errors > 0 && <span className="tag">{errors} {t("error")}</span>}
        <ChevronRight size={13} className={`chev ${open ? "open" : ""}`} />
      </button>
      {open && (
        <div className="sg-list">
          {groupRows(items).map((r) => (r.kind === "group" ? <StepGroup key={r.id} items={r.items} /> : <ItemView key={r.it.id} it={r.it} />))}
        </div>
      )}
    </div>
  );
}

function AssistantPanel({ width, centered }: { width?: number; centered?: boolean }) {
  const items = useCode((s) => s.items);
  const running = useCode((s) => s.running);
  const activity = useCode((s) => s.activity);
  const mode = useCode((s) => s.mode);
  const thinking = useCode((s) => s.thinking);
  const pcAccess = useCode((s) => s.pcAccess);
  const pinned = useCode((s) => s.pinned);
  const active = useCode((s) => s.active);
  const sel = useCode((s) => s.selection);
  const taskStats = useCode((s) => s.taskStats);
  const engine = useStore((s) => s.engines.chat);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  // grow the box with its text, like Chat
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 260) + "px";
  }, [text]);

  const addImages = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (!list.length) return;
    if (engine?.status === "ready" && !engine.vision) useStore.getState().toast(t("This model can't see images (no vision projector)."), "error");
    for (const f of list) {
      try {
        const url = await imageToDataUrl(f);
        setImages((x) => [...x, url]);
      } catch (e) {
        useStore.getState().toast(String(e), "error");
      }
    }
  };

  const pending = items.filter((i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool" && i.status === "pending");
  const first = pending[0];

  // keyboard: Alt+Y = accept/run, Alt+N = reject/skip
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!first || !e.altKey) return;
      if (e.key.toLowerCase() === "y") (e.preventDefault(), decide(first.id, true));
      if (e.key.toLowerCase() === "n") (e.preventDefault(), decide(first.id, false));
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [first?.id]);

  const root = useCode((s) => s.root);
  const queue = useCode((s) => s.queue);
  const perm = useCode((s) => s.perm);
  const [cmds, setCmds] = useState<SlashCommand[]>(BUILTIN_COMMANDS);
  const [files, setFiles] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ kind: "slash" | "at"; items: { label: string; desc?: string; insert: string }[]; idx: number; start: number } | null>(null);
  const hist = useRef(-1);

  // commands (built-in + .niceai/commands) and the file list for @-mentions
  useEffect(() => {
    if (!root) return;
    customCommands(root).then((c) => setCmds([...BUILTIN_COMMANDS, ...c]));
    fsApi.tree(root, 20000).then(setFiles).catch(() => setFiles([]));
  }, [root, useCode((s) => s.treeTick)]);

  // export the session (from /export or the session menu)
  useEffect(() => {
    const h = async () => {
      const name = (useCode.getState().sessionTitle || "niceai-session").replace(/[^\w-]+/g, "-").slice(0, 50);
      const dest = await save({ defaultPath: `${await appApi.homeDir()}/${name}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] });
      if (dest) await appApi.writeText(dest, sessionMarkdown()).then(() => useStore.getState().toast(t("Session saved"), "success"));
    };
    window.addEventListener("niceai-export-session", h);
    return () => window.removeEventListener("niceai-export-session", h);
  }, []);

  // Esc stops the agent (when no menu is open)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && useCode.getState().running) stopAgent();
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  /** Suggestions while typing: "/" at the start → commands, "@…" before the caret → files. */
  const updateMenu = (v: string, caret: number) => {
    if (/^\/[\w-]*$/.test(v)) {
      const q = v.slice(1).toLowerCase();
      const items = cmds.filter((c) => c.name.startsWith(q)).map((c) => ({ label: "/" + c.name, desc: c.description + (c.custom ? " · custom" : ""), insert: "/" + c.name + " " }));
      setMenu(items.length ? { kind: "slash", items, idx: 0, start: 0 } : null);
      return;
    }
    const m = v.slice(0, caret).match(/(^|\s)@([\w./-]*)$/);
    if (m && files.length) {
      const q = m[2].toLowerCase();
      const ranked = files
        .filter((f) => f.toLowerCase().includes(q))
        .sort((a, b) => Number(!a.toLowerCase().split("/").pop()!.startsWith(q)) - Number(!b.toLowerCase().split("/").pop()!.startsWith(q)) || a.length - b.length)
        .slice(0, 8);
      setMenu(ranked.length ? { kind: "at", items: ranked.map((f) => ({ label: f, insert: "@" + f + " " })), idx: 0, start: caret - m[2].length - 1 } : null);
      return;
    }
    setMenu(null);
  };
  const applyMenu = (i: number) => {
    if (!menu) return;
    const it = menu.items[i];
    const el = ta.current;
    const caret = el?.selectionStart ?? text.length;
    const next = menu.kind === "slash" ? it.insert : text.slice(0, menu.start) + it.insert + text.slice(caret);
    setText(next);
    setMenu(null);
    requestAnimationFrame(() => {
      el?.focus();
      const pos = menu.kind === "slash" ? next.length : menu.start + it.insert.length;
      el?.setSelectionRange(pos, pos);
    });
  };
  const setMode = (m: "ask" | "plan" | "agent") => (useCode.setState({ mode: m }), saveCodePrefs({ mode: m }));

  const send = () => {
    const v = text.trim();
    if (!v && !images.length) return;
    if (!running && !v.startsWith("/") && !v.startsWith("#")) {
      const st = useStore.getState();
      const readyOrAuto =
        st.engines.chat?.status === "ready" ||
        st.engines.chat?.status === "loading" ||
        !!st.settings.defaultModel ||
        (st.engines.image && st.engines.image.status !== "off");
      if (!readyOrAuto) {
        st.toast(t("Load a model first (top right)."), "error");
        return;
      }
    }
    const imgs = images;
    setText("");
    setImages([]);
    setMenu(null);
    hist.current = -1;
    stick.current = true;
    if (running) queueMessage(v);
    else runInput(v || t("Look at this image."), imgs);
  };

  const ctxChips = useMemo(() => {
    const c: string[] = [];
    if (active && !active.startsWith("diff:")) c.push(active.split("/").pop()!);
    if (sel?.text.trim()) c.push(`${t("selection")} (${sel.text.split("\n").length} ${t("lines")})`);
    return c;
  }, [active, sel]);

  const hasWaitingApproval = items.some((i) => (i.kind === "tool" && i.status === "pending") || (i.kind === "question" && i.status === "pending") || (i.kind === "planreview" && i.status === "pending"));
  const hasStreamingAssistant = items.some((i) => i.kind === "assistant" && i.streaming);
  const showWorking = running && !hasWaitingApproval && !hasStreamingAssistant;

  return (
    <div className={`code-assistant ${centered ? "centered" : ""}`} style={width ? { width } : undefined}>
      <div className="as-head">
        <SegBox title="Shift+Tab">
          <button className={mode === "ask" ? "on" : ""} onClick={() => setMode("ask")} title={t("Ask: reads and suggests edits, never runs commands")}>
            <MessageSquare size={13} /> {t("Ask")}
          </button>
          <button className={mode === "plan" ? "on" : ""} onClick={() => setMode("plan")} title={t("Plan: researches read-only, then shows you a plan to approve")}>
            <MapIcon size={13} /> {t("Plan")}
          </button>
          <button className={mode === "agent" ? "on" : ""} onClick={() => setMode("agent")} title={t("Agent: builds, runs checks and tests in the browser")}>
            <Bot size={13} /> Agent
          </button>
        </SegBox>
        <SessionMenu />
        <span className="grow" />
        {taskStats && taskStats.steps > 0 && <StatsLine s={taskStats} compact />}
        <button className="icon-btn" title={t("Stop background servers and the browser")} onClick={() => stopBackground()}>
          <Power size={14} />
        </button>
        <button className="icon-btn" title={t("New session")} onClick={() => newSession()}>
          <Plus size={15} />
        </button>
      </div>
      <div
        className="as-items"
        ref={scroller}
        onScroll={() => {
          const el = scroller.current!;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        <div className="as-col msg-col">
          {items.length === 0 && (
            <div className="as-empty">
              <h3>{mode === "agent" ? t("What should we build?") : t("Ask about your code")}</h3>
              <p className="muted">{t("The agent reads your code, makes changes you review, runs checks, and looks at web pages in a hidden browser to test its work.")}</p>
              <div className="as-examples">
                {[t("Add a dark mode toggle to the settings page"), t("Why does the build fail? Fix it."), t("Explain how the login works")].map((ex) => (
                  <button key={ex} className="as-example" onClick={() => (setText(ex), ta.current?.focus())}>
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          )}
          {groupRows(items).map((r) => (r.kind === "group" ? <StepGroup key={r.id} items={r.items} /> : <ItemView key={r.it.id} it={r.it} />))}
          {showWorking && (
            <ActivityStatus
              kind={activity?.kind ?? "loading"}
              label={activity?.label}
              detail={activity?.detail}
              started={activity?.started}
            />
          )}
        </div>
      </div>
      <div className="pca-wrap">
        <PcApproval />
      </div>
      {first && (
        <div className="approve-bar">
          <div className="ab-text">
            {first.diff ? (
              <>
                <FileText size={14} />
                <span>
                  {first.diff.isNew ? t("Create") : t("Edit")} <b className="mono">{first.diff.path}</b>
                </span>
              </>
            ) : (
              <>
                {first.ask === "Open" ? <Globe size={14} /> : first.ask === "Start" ? <Server size={14} /> : <TermIcon size={14} />}
                <span>
                  {t(first.ask ?? "Run")} <b className="mono">{first.command ?? String(first.args.command ?? "")}</b>
                </span>
              </>
            )}
            {pending.length > 1 && <span className="muted small">+{pending.length - 1}</span>}
          </div>
          <div className="ab-btns">
            <button className="btn small ghost" onClick={() => document.getElementById(`item-${first.id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
              {t("Show")}
            </button>
            <button className="btn small" onClick={() => decide(first.id, false)} title="Alt+N">
              {first.diff ? t("Reject") : t("Skip")}
            </button>
            {first.allowable && (
              <button className="btn small ghost" onClick={() => decide(first.id, true, true)} title={t("Never ask again for commands starting like this in this project")}>
                {t("Always allow")}
              </button>
            )}
            <button className={`btn small ${first.danger ? "danger" : "primary"}`} onClick={() => decide(first.id, true)} title="Alt+Y">
              {first.diff ? (
                <>
                  <Check size={13} /> {t("Accept")}
                </>
              ) : (
                <>
                  <Play size={12} /> {t(first.ask ?? "Run")}
                </>
              )}
            </button>
          </div>
        </div>
      )}
      <div className={`composer-wrap code-composer ${dragging ? "drag" : ""}`}>
        <PlanCard />
        {!running && items.length > 0 && <WorkflowBar disabled={running || engine?.status !== "ready"} />}
        {items.length === 0 && <WorkflowBar disabled={engine?.status !== "ready"} />}
        {queue.length > 0 && (
          <div className="queue-list">
            {queue.map((q, i) => (
              <span key={i} className="queue-chip" title={q}>
                <Hourglass size={12} /> <span className="ellipsis">{q}</span>
                <button onClick={() => useCode.setState((s) => ({ queue: s.queue.filter((_, j) => j !== i) }))}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div
          className="composer panel"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            addImages(e.dataTransfer.files);
          }}
        >
          {(ctxChips.length > 0 || pinned.length > 0) && (
            <div className="ctx-chips">
              {ctxChips.map((c) => (
                <span key={c} className="tag">
                  {c}
                </span>
              ))}
              {pinned.map((p) => (
                <span key={p} className="tag accent" title={p}>
                  <Pin size={10} /> {p.split("/").pop()}
                  <button onClick={() => useCode.setState((s) => ({ pinned: s.pinned.filter((x) => x !== p) }))}>
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {images.length > 0 && (
            <div className="attachments">
              {images.map((src, i) => (
                <div key={i} className="att-img">
                  <img src={src} />
                  <button onClick={() => setImages((x) => x.filter((_, j) => j !== i))}>
                    <X size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <textarea
            ref={ta}
            rows={1}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
              if (files.length) {
                e.preventDefault();
                addImages(files);
              }
            }}
            placeholder={
              engine?.status !== "ready"
                ? t("Load a model first (top right).")
                : running
                  ? t("Add a message — it reaches the agent at its next step…")
                  : mode === "plan"
                    ? t("What should we plan? (/ commands, @ files)")
                    : mode === "agent"
                      ? t("Give the agent a task… (/ commands, @ files, # memory)")
                      : t("Ask about your code… (/ commands, @ files)")
            }
            value={text}
            onChange={(e) => (setText(e.target.value), updateMenu(e.target.value, e.target.selectionStart ?? e.target.value.length))}
            onKeyDown={(e) => {
              if (menu) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const n = menu.items.length;
                  setMenu({ ...menu, idx: (menu.idx + (e.key === "ArrowDown" ? 1 : n - 1)) % n });
                  return;
                }
                if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                  e.preventDefault();
                  applyMenu(menu.idx);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setMenu(null);
                  return;
                }
              }
              if (e.key === "Tab" && e.shiftKey) {
                e.preventDefault();
                setMode(mode === "ask" ? "plan" : mode === "plan" ? "agent" : "ask");
                return;
              }
              const el = e.currentTarget;
              if ((e.key === "ArrowUp" || e.key === "ArrowDown") && root && (el.selectionStart === 0 || hist.current >= 0) && !e.shiftKey) {
                const h = promptHistory(root);
                if (e.key === "ArrowUp" && h.length && (hist.current >= 0 || !text.trim() || el.selectionStart === 0)) {
                  e.preventDefault();
                  hist.current = Math.min(h.length - 1, hist.current + 1);
                  setText(h[hist.current]);
                  return;
                }
                if (e.key === "ArrowDown" && hist.current >= 0) {
                  e.preventDefault();
                  hist.current -= 1;
                  setText(hist.current >= 0 ? h[hist.current] : "");
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            onBlur={() => setTimeout(() => setMenu(null), 150)}
          />
          {menu && (
            <div className="cmd-menu panel">
              {menu.items.map((it, i) => (
                <button key={it.label} className={i === menu.idx ? "on" : ""} onMouseEnter={() => setMenu({ ...menu, idx: i })} onMouseDown={(e) => (e.preventDefault(), applyMenu(i))}>
                  <span className="mono">{it.label}</span>
                  {it.desc && <span className="muted small ellipsis">{it.desc}</span>}
                </button>
              ))}
            </div>
          )}
          <div className="composer-bar">
            <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => e.target.files && (addImages(e.target.files), (e.target.value = ""))} />
            <button className="chip-btn" title={t("Add image (or paste with Ctrl+V)")} onClick={() => fileInput.current?.click()}>
              <Paperclip size={15} />
            </button>
            <button className={`chip-btn ${thinking ? "on" : ""}`} title={t("Think before answering (slower, better for hard problems)")} onClick={() => (useCode.setState({ thinking: !thinking }), saveCodePrefs({ thinking: !thinking }))}>
              <Brain size={15} /> <span>{t("Think")}</span>
            </button>
            {thinking && <DepthSelect />}
            <button className={`chip-btn ${pcAccess ? "on" : ""}`} title={t("Let the AI use your whole PC, not just this project (asks for permission)")} onClick={() => useCode.setState({ pcAccess: !pcAccess })}>
              <Monitor size={15} /> <span>PC</span>
            </button>
            <Select
              className={`depth-select perm-select ${perm === "auto" ? "warn" : ""}`}
              placement="up"
              value={perm}
              title={t("What the agent may do without asking. Dangerous commands always ask.")}
              options={[
                { value: "ask", label: t("Ask first") },
                { value: "edits", label: t("Accept edits") },
                { value: "auto", label: t("Auto") },
              ]}
              onChange={(v) => {
                useCode.setState({ perm: v });
                saveCodePrefs({ perm: v });
              }}
            />
            <span className="grow" />
            {running && (text.trim() ? (
              <button key="queue" className="send" title={t("Send to the agent at its next step")} onClick={send}>
                <ArrowUp size={17} strokeWidth={2.4} />
              </button>
            ) : (
              <button key="stop" className="send stop" title={`${t("Stop")} (Esc)`} onClick={stopAgent}>
                <Square size={11} fill="currentColor" />
              </button>
            ))}
            {!running && (
              <button key="send" className="send" title={t("Send")} disabled={!text.trim() && !images.length} onClick={send}>
                <ArrowUp size={17} strokeWidth={2.4} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function DepthSelect() {
  const depth = useStore((s) => s.settings.thinkDepth);
  return (
    <Select
      className="depth-select"
      placement="up"
      value={depth}
      title={t("Thinking depth")}
      options={[
        { value: "low", label: t("Low") },
        { value: "medium", label: t("Medium") },
        { value: "high", label: t("High") },
      ]}
      onChange={(v) => useStore.getState().set({ thinkDepth: v })}
    />
  );
}

/** Small icon per tool, so a long run is easy to scan. */
function toolIcon(name: string, status: string) {
  if (status === "running") return <Loader2 size={12} className="spin" />;
  if (status === "error") return <AlertTriangle size={12} />;
  if (name.startsWith("browser_")) return <Globe size={12} />;
  if (name.endsWith("_server") || name === "server_output") return <Server size={12} />;
  if (name === "check_project") return <ShieldCheck size={12} />;
  if (name === "update_plan") return <ListChecks size={12} />;
  if (name === "run_subagent") return <Users size={12} />;
  if (name === "compact") return <Layers size={12} />;
  if (name === "self_check") return <ShieldCheck size={12} />;
  if (name === "web_search" || name === "fetch_url") return <Globe size={12} />;
  if (name === "view_image") return <ImageIcon size={12} />;
  return <Search size={12} />;
}

const ItemView = memo(function ItemView({ it }: { it: Item }) {
  const root = useCode((s) => s.root);
  const activity = useCode((s) => (it.kind === "assistant" && it.streaming ? s.activity : null));
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedOut, setCopiedOut] = useState(false);
  if (it.kind === "stats") {
    return (
      <div className="as-stats">
        <StatsLine s={it.stats} />
      </div>
    );
  }
  if (it.kind === "question") return <QuestionCard it={it} />;
  if (it.kind === "planreview") return <PlanCard2 it={it} />;
  if (it.kind === "user") {
    const changed = it.checkpoint ? Object.keys(it.checkpoint).length : 0;
    return (
      <div className={`msg user ${it.queued ? "queued" : ""}`}>
        {changed > 0 && <RewindButton id={it.id} files={changed} />}
        <div className="bubble">
          {it.queued && (
            <div className="queued-tag">
              <Hourglass size={11} /> {t("sent while it was working")}
            </div>
          )}
          {it.images && (
            <div className="msg-images">
              {it.images.map((src, i) => (
                <img key={i} src={src} />
              ))}
            </div>
          )}
          <div className="user-text">{it.text}</div>
        </div>
        {it.context && it.context.filter((c) => c !== "quick action").length > 0 && <div className="msg-context muted small">{it.context.filter((c) => c !== "quick action").join(" · ")}</div>}
      </div>
    );
  }
  if (it.kind === "assistant") {
    const waitingFirst = !!it.streaming && !it.text && !it.reasoning && !it.writing && !it.error;
    const writingKind: ActivityKind =
      it.writing?.name === "create_file"
        ? "cooking"
        : it.writing?.name === "edit_file" || it.writing?.name === "multi_edit"
          ? "writing"
          : it.writing?.name === "run_command" || it.writing?.name === "start_server" || it.writing?.name === "check_project"
            ? "running"
            : it.writing?.name === "read_file" || it.writing?.name === "search_code" || it.writing?.name === "find_files" || it.writing?.name === "list_files"
              ? "searching"
              : "cooking";
    const writingLabel =
      it.writing?.name === "create_file"
        ? t("Cooking")
        : it.writing?.name === "edit_file" || it.writing?.name === "multi_edit"
          ? t("Writing")
          : it.writing?.name === "run_command" || it.writing?.name === "start_server"
            ? t("Preparing command…")
            : writingKind === "searching"
              ? t("Searching…")
              : t("Cooking…");
    const inFence = !!it.text && (it.text.match(/^```/gm)?.length ?? 0) % 2 === 1;
    return (
      <div className="msg assistant as-assistant">
        {waitingFirst && (
          <ActivityStatus
            kind={activity?.kind ?? "loading"}
            label={activity?.label}
            detail={activity?.detail}
            started={activity?.started}
          />
        )}
        {it.reasoning && <ThinkBox text={it.reasoning} live={!!it.streaming && !it.text && !it.writing} ms={it.thinkMs} />}
        {it.text && <Markdown text={it.text} streaming={it.streaming} cwd={root} />}
        {it.text && it.streaming && !it.writing && (
          <ActivityStatus kind={inFence ? "cooking" : "writing"} className="compact" />
        )}
        {it.writing && it.streaming && (
          <ActivityStatus
            kind={writingKind}
            label={writingLabel}
            detail={it.writing.path ? <b className="mono">{it.writing.path}</b> : undefined}
            meta={`${it.writing.lines > 0 ? `${it.writing.lines} ${t("lines")} · ` : ""}${(it.writing.chars / 1000).toFixed(1)}k ${t("chars")}`}
            className="writing-pill"
          />
        )}
        {it.error && (
          <div className="msg-error">
            <AlertTriangle size={13} /> {it.error}
          </div>
        )}
      </div>
    );
  }
  // tool
  const pending = it.status === "pending";
  if (it.diff) {
    return (
      <div id={`item-${it.id}`} className={`as-tool edit st-${it.status} ${it.sub ? "sub" : ""}`}>
        <div className="tool-head static">
          <FileText size={13} />
          <span className="tool-name">{it.diff.isNew ? t("New file") : t("Edit")}</span>
          <span className="ellipsis mono small">{it.diff.path}</span>
          <span className="grow" />
          {pending ? (
            <>
              <button className="btn small" onClick={() => decide(it.id, false)}>
                <Ban size={12} /> {t("Reject")}
              </button>
              <button className="btn small primary" onClick={() => decide(it.id, true)}>
                <Check size={12} /> {t("Accept")}
              </button>
            </>
          ) : (
            <StatusTag s={it.status} />
          )}
        </div>
        <TextDiff before={it.diff.before} after={it.diff.after} maxRows={pending ? 160 : 40} />
      </div>
    );
  }
  if (it.command !== undefined || it.name === "run_command") {
    const verb = it.ask ?? "Run";
    const cmdStr = it.command ?? String(it.args.command ?? "");
    return (
      <div id={`item-${it.id}`} className={`as-tool cmd st-${it.status} ${it.sub ? "sub" : ""} ${it.danger ? "danger" : ""}`}>
        {it.danger && it.status === "pending" && (
          <div className="danger-line">
            <ShieldAlert size={13} /> {t("Careful: this command")} {t(it.danger)}. {t("It always asks, even in Auto.")}
          </div>
        )}
        <div className="tool-head static">
          {verb === "Open" ? <Globe size={13} /> : verb === "Start" ? <Server size={13} /> : it.name === "check_project" ? <ShieldCheck size={13} /> : <TermIcon size={13} />}
          <code className="ellipsis mono small cmd-text" title={cmdStr}>
            {it.status === "pending" || it.name === "run_command" ? cmdStr : it.summary}
          </code>
          <span className="grow" />
          {cmdStr && (
            <button
              className="icon-btn tiny"
              title={t("Copy")}
              onClick={() => {
                void copyText(cmdStr);
                setCopiedCmd(true);
                setTimeout(() => setCopiedCmd(false), 1200);
              }}
            >
              {copiedCmd ? <Check size={12} /> : <Copy size={12} />}
            </button>
          )}
          {it.exitCode !== undefined && it.status !== "pending" && <span className={`tag ${it.exitCode === 0 ? "ok" : ""}`}>{it.exitCode === 0 ? "OK" : `exit ${it.exitCode ?? "?"}`}</span>}
          {pending ? (
            <>
              <button className="btn small" onClick={() => decide(it.id, false)}>
                {t("Skip")}
              </button>
              {it.allowable && (
                <button className="btn small ghost" title={t("Run it, and never ask again for commands starting like this in this project")} onClick={() => decide(it.id, true, true)}>
                  {t("Always allow")} <code>{commandPrefix(cmdStr)}</code>
                </button>
              )}
              <button className={`btn small ${it.danger ? "danger" : "primary"}`} onClick={() => decide(it.id, true)}>
                <Play size={12} /> {t(verb)}
              </button>
            </>
          ) : (
            <>
              {it.status !== "running" && cmdStr && it.name === "run_command" && (
                <button className="icon-btn tiny" title={t("Run")} onClick={() => rerunCommand(it.id)}>
                  <Play size={12} />
                </button>
              )}
              <StatusTag s={it.status} />
            </>
          )}
        </div>
        {it.image && <img className={`tool-shot ${zoom ? "zoom" : ""}`} src={it.image} onClick={() => setZoom(!zoom)} />}
        {it.output !== undefined && (
          <>
            <div className="tool-head cmd-out-head" onClick={() => setOpen(!open)}>
              <span className="muted small">{t("Output")}</span>
              <span className="grow" />
              {it.output && (
                <button
                  className="icon-btn tiny"
                  title={t("Copy")}
                  onClick={(e) => {
                    e.stopPropagation();
                    void copyText(it.output ?? "");
                    setCopiedOut(true);
                    setTimeout(() => setCopiedOut(false), 1200);
                  }}
                >
                  {copiedOut ? <Check size={12} /> : <Copy size={12} />}
                </button>
              )}
              <ChevronDown size={12} className={`chev ${open ? "open" : ""}`} />
            </div>
            {open && <pre className="tool-result">{it.output || "(no output)"}</pre>}
          </>
        )}
      </div>
    );
  }
  return (
    <div className={`as-tool small-tool st-${it.status} ${it.image ? "has-shot" : ""} ${it.sub ? "sub" : ""} ${it.name === "run_subagent" ? "subagent" : ""}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        {toolIcon(it.name, it.status)}
        <span className="ellipsis small">{it.summary}</span>
        {it.output && <ChevronDown size={12} className={`chev ${open ? "open" : ""}`} />}
      </button>
      {it.image && <img className={`tool-shot ${zoom ? "zoom" : ""}`} src={it.image} title={t("Click to enlarge")} onClick={() => setZoom(!zoom)} />}
      {open && it.output && <pre className="tool-result">{it.output}</pre>}
    </div>
  );
});

function StatusTag({ s }: { s: string }) {
  if (s === "accepted") return <span className="tag ok">{t("applied")}</span>;
  if (s === "rejected") return <span className="tag">{t("rejected")}</span>;
  if (s === "skipped") return <span className="tag">{t("skipped")}</span>;
  if (s === "running") return <Loader2 size={12} className="spin" />;
  if (s === "error") return <span className="tag">{t("error")}</span>;
  if (s === "pending") return <span className="tag accent">{t("waiting for you")}</span>;
  return null;
}

/* ---------------- questions, plans, rewind, sessions ---------------- */

function QuestionCard({ it }: { it: Extract<Item, { kind: "question" }> }) {
  const [other, setOther] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const pending = it.status === "pending";
  useEffect(() => {
    if (!pending || it.multi) return;
    const h = (e: KeyboardEvent) => {
      const n = Number(e.key);
      if (e.altKey && n >= 1 && n <= it.options.length) (e.preventDefault(), answerQuestion(it.id, it.options[n - 1].label));
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [pending, it.id]);
  return (
    <div className={`question-card ${pending ? "pending" : ""}`}>
      <div className="qc-head">
        <CircleHelpIcon /> <span>{it.question}</span>
      </div>
      {pending ? (
        <>
          <div className="qc-options">
            {it.options.map((o, i) =>
              it.multi ? (
                <label key={o.label} className={`qc-opt ${picked.includes(o.label) ? "on" : ""}`}>
                  <input type="checkbox" checked={picked.includes(o.label)} onChange={() => setPicked((p) => (p.includes(o.label) ? p.filter((x) => x !== o.label) : [...p, o.label]))} />
                  <span>
                    <b>{o.label}</b>
                    {o.description && <span className="muted small">{o.description}</span>}
                  </span>
                </label>
              ) : (
                <button key={o.label} className="qc-opt" onClick={() => answerQuestion(it.id, o.label)} title={`Alt+${i + 1}`}>
                  <span className="qc-key">{i + 1}</span>
                  <span>
                    <b>{o.label}</b>
                    {o.description && <span className="muted small">{o.description}</span>}
                  </span>
                </button>
              ),
            )}
          </div>
          <div className="qc-other">
            <input
              className="input"
              placeholder={t("Or type your own answer…")}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && other.trim() && answerQuestion(it.id, other.trim())}
            />
            {it.multi && (
              <button className="btn small primary" disabled={!picked.length && !other.trim()} onClick={() => answerQuestion(it.id, [...picked, other.trim()].filter(Boolean).join(", "))}>
                {t("Answer")}
              </button>
            )}
            {!it.multi && other.trim() && (
              <button className="btn small primary" onClick={() => answerQuestion(it.id, other.trim())}>
                {t("Answer")}
              </button>
            )}
            <button className="btn small ghost" onClick={() => answerQuestion(it.id, null)}>
              {t("Skip")}
            </button>
          </div>
        </>
      ) : (
        <div className="qc-answer">{it.status === "skipped" ? <span className="muted">{t("skipped — the agent decides")}</span> : <b>{it.answer}</b>}</div>
      )}
    </div>
  );
}
const CircleHelpIcon = () => <MessageSquare size={14} className="qc-icon" />;

function PlanCard2({ it }: { it: Extract<Item, { kind: "planreview" }> }) {
  const root = useCode((s) => s.root);
  const [fb, setFb] = useState<string | null>(null);
  const pending = it.status === "pending";
  return (
    <div className={`planreview ${it.status}`}>
      <div className="pr-head">
        <MapIcon size={14} /> <b>{t("Plan")}</b>
        <span className="grow" />
        {it.status === "approved" && <span className="tag ok">{t("approved")}</span>}
        {it.status === "rejected" && <span className="tag">{t("sent back")}</span>}
      </div>
      <Markdown text={it.plan} cwd={root} className="pr-body" />
      {it.feedback && <div className="pr-feedback muted small">↳ {it.feedback}</div>}
      {pending && (
        <div className="pr-actions">
          {fb === null ? (
            <>
              <button className="btn small" onClick={() => setFb("")}>
                <Pencil size={12} /> {t("Change…")}
              </button>
              <button className="btn small primary" onClick={() => reviewPlan(it.id, true)}>
                <Check size={12} /> {t("Approve & build")}
              </button>
            </>
          ) : (
            <>
              <input
                className="input grow"
                autoFocus
                placeholder={t("What should change?")}
                value={fb}
                onChange={(e) => setFb(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && fb.trim() && reviewPlan(it.id, false, fb.trim())}
              />
              <button className="btn small primary" disabled={!fb.trim()} onClick={() => reviewPlan(it.id, false, fb.trim())}>
                {t("Send")}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function RewindButton({ id, files }: { id: string; files: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", h);
    return () => window.removeEventListener("mousedown", h);
  }, [open]);
  return (
    <div className="rewind" ref={ref}>
      <button className="icon-btn tiny" title={t("Rewind")} onClick={() => setOpen(!open)}>
        <Undo2 size={13} />
      </button>
      {open && (
        <div className="menu panel rewind-menu">
          <button onClick={() => (setOpen(false), rewind(id, false))}>
            <Undo2 size={13} /> {t("Undo file changes since here")} <span className="muted small">({files})</span>
          </button>
          <button onClick={async () => (setOpen(false), (await askConfirm(t("Undo the file changes AND remove this message and everything after it from the conversation?"))) && rewind(id, true))}>
            <History size={13} /> {t("Undo changes and rewind the chat")}
          </button>
        </div>
      )}
    </div>
  );
}

function SessionMenu() {
  const root = useCode((s) => s.root);
  const sessionId = useCode((s) => s.sessionId);
  const title = useCode((s) => s.sessionTitle);
  const items = useCode((s) => s.items);
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<SessionInfo[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && root) listSessions(root).then(setList);
  }, [open, root]);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("mousedown", h);
    return () => window.removeEventListener("mousedown", h);
  }, [open]);
  const shown = title || (items.find((i) => i.kind === "user") as Extract<Item, { kind: "user" }> | undefined)?.text || t("New session");
  const ago = (ms: number) => {
    const m = Math.round((Date.now() - ms) / 60000);
    return m < 1 ? t("now") : m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
  };
  return (
    <div className="session-menu" ref={ref}>
      <button className="sm-btn" onClick={() => setOpen(!open)} title={t("Sessions")}>
        <History size={13} /> <span className="ellipsis">{shown}</span> <ChevronDown size={12} />
      </button>
      {open && (
        <div className="menu panel sm-pop">
          <button onClick={() => (setOpen(false), newSession())}>
            <Plus size={13} /> {t("New session")}
          </button>
          <div className="sm-list">
            {list.map((s) => (
              <div key={s.id} className={`sm-row ${s.id === sessionId ? "on" : ""}`}>
                <button className="sm-open" onClick={() => (setOpen(false), openSession(s.id))}>
                  <span className="ellipsis">{s.title}</span>
                  <span className="muted small">
                    {s.messages} · {ago(s.updatedAt)}
                  </span>
                </button>
                <button
                  className="icon-btn tiny"
                  title={t("Rename")}
                  onClick={async () => {
                    const v = await askText(t("Session name"), s.title);
                    if (v?.trim()) (await renameSession(s.id, v), root && setList(await listSessions(root)));
                  }}
                >
                  <Pencil size={11} />
                </button>
                <button
                  className="icon-btn tiny"
                  title={t("Delete")}
                  onClick={async () => {
                    if (await askConfirm(`${t("Delete session")} "${s.title}"?`)) (await deleteSession(s.id), root && setList(await listSessions(root)));
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            ))}
            {list.length === 0 && <div className="muted small pad">{t("No saved sessions yet")}</div>}
          </div>
          <button onClick={() => (setOpen(false), window.dispatchEvent(new Event("niceai-export-session")))}>
            <FileText size={13} /> {t("Export as Markdown")}
          </button>
        </div>
      )}
    </div>
  );
}
