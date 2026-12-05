// Code tab: project state, file access, and the coding agent loop.
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { db, uid } from "./db";
import { backToChat } from "./create";
import { useStore } from "./store";
import { friendlyError, isLooping, memoryFullMsg, streamCompletion, thinkingKwargs } from "./llm";
import type { ToolDef } from "./tools";
import { imageToDataUrl } from "./files";
import { PC_TOOLS, isPcTool, pcSystemPrompt, runPcTool } from "./pc";
import { WEB_TOOLS, runTool } from "./tools";
import {
  BUILTIN_COMMANDS, MEMORY_FILE, addMemoryNote, allowCommand, customCommandText, dangerOf, isAllowed, mentionedPaths, notify, projectMemory,
  rememberPrompt, syntaxCheck,
} from "./harness";
import { browserClose, browserStatus, click as browserClick, evalJs, isLocalUrl, openPage, browserLogs, readText, screenshot, typeText } from "./browser";

/* ---------------- backend wrappers ---------------- */

export interface FsEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
}
export interface RunResult {
  code: number | null;
  output: string;
  timed_out: boolean;
  ms: number;
}

export const fsApi = {
  list: (path: string) => invoke<FsEntry[]>("fs_list", { path }),
  tree: (root: string, max?: number) => invoke<string[]>("project_tree", { root, max }),
  read: (root: string, path: string) => invoke<string>("fs_read", { root, path }),
  write: (root: string, path: string, contents: string) => invoke<void>("fs_write", { root, path, contents }),
  exists: (root: string, path: string) => invoke<boolean>("fs_exists", { root, path }),
  readBytes: (root: string, path: string) => invoke<ArrayBuffer>("fs_read_bytes", { root, path }),
  search: (root: string, query: string, max?: number) => invoke<{ path: string; line: number; text: string }[]>("fs_search", { root, query, max }),
  shell: (cwd: string, command: string, timeoutSecs?: number) => invoke<RunResult>("run_shell", { cwd, command, timeoutSecs }),
  prog: (cwd: string, program: string, args: string[], timeoutSecs?: number) => invoke<RunResult>("run_program", { cwd, program, args, timeoutSecs }),
};

export const git = (root: string, ...args: string[]) => fsApi.prog(root, "git", args, 60);

export const rel = (root: string, p: string) => (p.startsWith(root + "/") ? p.slice(root.length + 1) : p);

/* ---------------- state ---------------- */

export interface Tab {
  path: string; // relative to root
  kind: "file" | "diff";
  content: string; // last saved / loaded content
  dirty: boolean;
  version: number; // bumps when reloaded from disk
}

export interface Selection {
  path: string;
  from: number;
  to: number;
  text: string;
}

export type Item =
  | {
      kind: "user";
      id: string;
      text: string;
      context?: string[];
      images?: string[];
      /** length of the model history before this message (for "rewind chat") */
      apiIndex?: number;
      /** file contents before this task changed them (null = file did not exist) — for Rewind */
      checkpoint?: Record<string, string | null>;
      /** sent while the agent was working */
      queued?: boolean;
    }
  | { kind: "question"; id: string; question: string; options: { label: string; description?: string }[]; multi?: boolean; status: "pending" | "answered" | "skipped"; answer?: string }
  | { kind: "planreview"; id: string; plan: string; status: "pending" | "approved" | "rejected"; feedback?: string }
  | {
      kind: "assistant";
      id: string;
      text: string;
      reasoning: string;
      streaming?: boolean;
      error?: string;
      tps?: number;
      thinkMs?: number;
      writing?: { name: string; path?: string; chars: number; lines: number };
    }
  | {
      kind: "tool";
      id: string;
      name: string;
      args: Record<string, unknown>;
      status: "running" | "done" | "error" | "pending" | "accepted" | "rejected" | "skipped";
      summary: string;
      output?: string;
      diff?: { path: string; before: string; after: string; isNew: boolean };
      image?: string;
      command?: string;
      /** approval button verb for command-like tools ("Run", "Start", "Open") */
      ask?: string;
      /** step done by a subagent (shown indented under its card) */
      sub?: boolean;
      /** why this command is dangerous (always asks, shown in red) */
      danger?: string;
      /** offer "Always allow" for this command */
      allowable?: boolean;
      exitCode?: number | null;
    }
  | { kind: "stats"; id: string; stats: TaskStats };

/** Token use of one agent task, and what the same task would cost through a paid API. */
export interface TaskStats {
  inTok: number; // input tokens an API would bill (whole prompt, every step)
  cachedTok: number; // part of inTok llama.cpp reused from its cache
  outTok: number; // generated tokens incl. thinking
  genMs: number; // time spent generating
  steps: number;
  ms: number; // wall time
  lastIn: number; // prompt size of the newest step = how full the model's memory is
  cost: number; // USD at the comparison price
  priceLabel: string;
}

export interface PlanStep {
  text: string;
  done: boolean;
}

interface ApiMsg {
  role: string;
  content: unknown;
  reasoning_content?: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export interface CodeActivity {
  kind: "loading" | "thinking" | "cooking" | "writing" | "searching" | "running" | "compacting";
  label?: string;
  detail?: string;
  started: number;
}

interface CodeState {
  root: string | null;
  tabs: Tab[];
  active: string | null;
  pinned: string[];
  selection: Selection | null;
  mode: "ask" | "plan" | "agent";
  /** ask = every edit and command asks; edits = file edits apply directly; auto = edits + commands (dangerous ones still ask) */
  perm: "ask" | "edits" | "auto";
  /** messages typed while the agent works; delivered at its next step */
  queue: string[];
  sessionId: string;
  sessionTitle: string;
  /** project memory files loaded for this session (NICEAI.md, CLAUDE.md …) */
  memoryFiles: string[];
  pcAccess: boolean;
  thinking: boolean;
  items: Item[];
  api: ApiMsg[];
  running: boolean;
  /** live contextual status shown while the agent is working */
  activity: CodeActivity | null;
  terminal: boolean;
  gitTick: number;
  treeTick: number;
  /** the agent's own to-do list for the current task (update_plan tool) */
  plan: PlanStep[];
  /** live token/speed/cost numbers of the running (or last) task */
  taskStats: TaskStats | null;
  set: (p: Partial<CodeState>) => void;
}

export const useCode = create<CodeState>((set) => ({
  root: null,
  tabs: [],
  active: null,
  pinned: [],
  selection: null,
  mode: "agent",
  perm: "ask",
  queue: [],
  sessionId: uid(),
  sessionTitle: "",
  memoryFiles: [],
  pcAccess: false,
  thinking: true,
  items: [],
  api: [],
  running: false,
  activity: null,
  terminal: false,
  gitTick: 0,
  treeTick: 0,
  plan: [],
  taskStats: null,
  set: (p) => set(p),
}));

const LS_KEY = "niceai-code";
export function loadCodePrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(LS_KEY) ?? "{}");
    return { root: p.root ?? null, recent: (p.recent ?? []) as string[], mode: p.mode ?? "agent", thinking: p.thinking ?? true, perm: (p.perm ?? "ask") as "ask" | "edits" | "auto" };
  } catch {
    return { root: null, recent: [] as string[], mode: "agent" as const, thinking: true, perm: "ask" as const };
  }
}
export function saveCodePrefs(p: { root?: string | null; recent?: string[]; mode?: string; thinking?: boolean; perm?: string }) {
  const cur = loadCodePrefs();
  localStorage.setItem(LS_KEY, JSON.stringify({ ...cur, ...p }));
}

/* ---------------- sessions (several per project) ---------------- */

const sessionTitleOf = (items: Item[]) => {
  const u = items.find((i) => i.kind === "user") as Extract<Item, { kind: "user" }> | undefined;
  return u ? u.text.replace(/\s+/g, " ").slice(0, 60) : "";
};

let saveTimer: ReturnType<typeof setTimeout> | 0 = 0;
function persistSession() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = 0;
    const { root, items, api, sessionId, sessionTitle } = useCode.getState();
    if (!root || !items.length) return;
    const title = sessionTitle || sessionTitleOf(items);
    db.codeSessions.put({ id: sessionId, root, title, items: items.map((i) => ({ ...i, streaming: false })), api, updatedAt: Date.now() }).catch(() => {});
  }, 600);
}

export interface SessionInfo {
  id: string;
  title: string;
  updatedAt: number;
  messages: number;
}

/** Sessions of a project, newest first. Moves the single session of older NiceAI versions over. */
export async function listSessions(root: string): Promise<SessionInfo[]> {
  const legacy = await db.codeSessions.get(root).catch(() => undefined);
  if (legacy && !legacy.root) {
    await db.codeSessions.put({ ...legacy, id: uid(), root, title: sessionTitleOf(legacy.items as Item[]) || "Earlier session" });
    await db.codeSessions.delete(root);
  }
  const rows = await db.codeSessions.where("root").equals(root).toArray().catch(() => []);
  return rows
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((r) => ({ id: r.id, title: r.title || sessionTitleOf(r.items as Item[]) || "Untitled", updatedAt: r.updatedAt, messages: (r.items as Item[]).filter((i) => i.kind === "user").length }));
}

/** Keep the system prompt's project file list stable within a session so llama-server's KV prompt cache hits across turns. */
let cachedTree: { sessionId: string; root: string; lines: string[] } | null = null;
let cachedBrowserBinary: boolean | null = null;

function setActivity(kind: CodeActivity["kind"], detail?: string, label?: string) {
  useCode.setState((s) => {
    const started = s.activity?.kind === kind ? s.activity.started : Date.now();
    return { activity: { kind, label, detail, started } };
  });
}

function toolActivityKind(name: string): CodeActivity["kind"] {
  if (name === "create_file") return "cooking";
  if (name === "edit_file" || name === "multi_edit") return "writing";
  if (name === "run_command" || name === "check_project" || name === "start_server" || name === "stop_server" || name.startsWith("browser_")) return "running";
  if (name === "read_file" || name === "list_files" || name === "find_files" || name === "search_code" || name === "file_outline" || name === "web_search" || name === "fetch_url" || name === "git_diff" || name === "git_status" || name === "git_log") return "searching";
  return "cooking";
}

export async function openSession(id: string) {
  const st = useCode.getState();
  if (st.running) stopAgent();
  cachedTree = null;
  const sess = await db.codeSessions.get(id).catch(() => undefined);
  useCode.setState({ sessionId: id, sessionTitle: sess?.title ?? "", items: (sess?.items as Item[]) ?? [], api: (sess?.api as ApiMsg[]) ?? [], plan: [], taskStats: null, queue: [], activity: null });
}

export async function renameSession(id: string, title: string) {
  await db.codeSessions.update(id, { title: title.trim().slice(0, 80) });
  if (useCode.getState().sessionId === id) useCode.setState({ sessionTitle: title.trim().slice(0, 80) });
}

export async function deleteSession(id: string) {
  await db.codeSessions.delete(id);
  if (useCode.getState().sessionId === id) newSession();
}

export async function openProject(root: string) {
  const st = useCode.getState();
  if (st.running) stopAgent();
  cachedTree = null;
  const prefs = loadCodePrefs();
  const recent = [root, ...prefs.recent.filter((r) => r !== root)].slice(0, 8);
  saveCodePrefs({ root, recent });
  useCode.setState({ root, tabs: [], active: null, pinned: [], selection: null, gitTick: Date.now(), treeTick: Date.now(), perm: prefs.perm, activity: null });
  const last = (await listSessions(root))[0];
  if (last) await openSession(last.id);
  else useCode.setState({ sessionId: uid(), sessionTitle: "", items: [], api: [], plan: [], taskStats: null, queue: [] });
  projectMemory(root).then((m) => useCode.setState({ memoryFiles: m.files }));
}

export function newSession() {
  if (useCode.getState().running) stopAgent();
  seen.clear();
  cachedTree = null;
  useCode.setState({ sessionId: uid(), sessionTitle: "", items: [], api: [], plan: [], taskStats: null, queue: [], activity: null });
}

/** The session as a Markdown document. */
export function sessionMarkdown(): string {
  const { items, root, sessionTitle } = useCode.getState();
  const out = [`# ${sessionTitle || sessionTitleOf(items) || "NiceAI session"}`, "", `Project: \`${root}\` · exported ${new Date().toLocaleString()}`, ""];
  for (const it of items) {
    if (it.kind === "user") out.push(`## 🧑 You`, "", it.text, "");
    else if (it.kind === "assistant" && it.text) out.push(`## ✨ NiceAI`, "", it.text, "");
    else if (it.kind === "tool") out.push(`- \`${it.name}\` ${it.summary}${it.diff ? ` (${it.status})` : ""}`);
    else if (it.kind === "question") out.push(`> **Question:** ${it.question}  \n> **Answer:** ${it.answer ?? "—"}`, "");
    else if (it.kind === "planreview") out.push(`### Plan (${it.status})`, "", it.plan, "");
    else if (it.kind === "stats") out.push("", `_${it.stats.steps} steps · ${(it.stats.inTok + it.stats.outTok).toLocaleString()} tokens · ≈ $${it.stats.cost.toFixed(3)} as API_`, "");
  }
  return out.join("\n");
}

/* ---------------- tabs ---------------- */

export async function openFile(path: string, line?: number) {
  const st = useCode.getState();
  if (!st.root) return;
  const existing = st.tabs.find((t) => t.path === path && t.kind === "file");
  if (existing) {
    useCode.setState({ active: path });
  } else {
    try {
      const content = await fsApi.read(st.root, path);
      useCode.setState((s) => ({ tabs: [...s.tabs, { path, kind: "file", content, dirty: false, version: 1 }], active: path }));
    } catch (e) {
      useStore.getState().toast(String(e), "error");
      return;
    }
  }
  if (line) pendingJump = { path, line };
}

export let pendingJump: { path: string; line: number } | null = null;
export const takeJump = (path: string) => {
  if (pendingJump?.path === path) {
    const j = pendingJump;
    pendingJump = null;
    return j.line;
  }
  return null;
};

export function openDiffTab(path: string, diffText: string) {
  const key = `diff:${path}`;
  useCode.setState((s) => {
    const tabs = s.tabs.filter((t) => t.path !== key);
    return { tabs: [...tabs, { path: key, kind: "diff", content: diffText, dirty: false, version: Date.now() }], active: key };
  });
}

export function closeTab(path: string) {
  useCode.setState((s) => {
    const idx = s.tabs.findIndex((t) => t.path === path);
    const tabs = s.tabs.filter((t) => t.path !== path);
    const active = s.active === path ? tabs[Math.max(0, idx - 1)]?.path ?? null : s.active;
    return { tabs, active };
  });
}

/** After a file changed on disk (agent edit), reload it in its tab unless the user has unsaved changes. */
async function reloadIfOpen(path: string) {
  const st = useCode.getState();
  const tab = st.tabs.find((t) => t.path === path && t.kind === "file");
  if (!tab || !st.root) return;
  if (tab.dirty) {
    useStore.getState().toast(`${path}: changed on disk, but you have unsaved edits in the editor`, "error");
    return;
  }
  const content = await fsApi.read(st.root, path);
  useCode.setState((s) => ({ tabs: s.tabs.map((t) => (t === tab ? { ...t, content, version: t.version + 1 } : t)) }));
}

/* ---------------- tools ---------------- */

const IMAGE_TOOL: ToolDef = {
  type: "function",
  function: {
    name: "view_image",
    description:
      "Look at an image file in the project (png, jpg, jpeg, webp, gif, bmp). Use it for reference pictures, mockups, screenshots, textures or sprites. You will see the image right after this call.",
    parameters: { type: "object", properties: { path: { type: "string", description: "Image path relative to project root" } }, required: ["path"] },
  },
};

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;

/** Image the agent opened with view_image; attached to that tool result (keeps the model's plan in context). */
let pendingImages: { path: string; url: string }[] = [];

const OUTLINE_TOOL: ToolDef = {
  type: "function",
  function: {
    name: "file_outline",
    description:
      "Short overview of a code file: the line numbers of its functions, classes, constants and exports. Much cheaper than read_file — use it to remember what a big file contains.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
};

/** Top-level-ish definitions of a code file, with line numbers. */
function outline(text: string): string {
  const out: string[] = [];
  const re =
    /^\s{0,4}(export\s+)?(default\s+)?(async\s+)?(function\*?\s+[\w$]+|class\s+[\w$]+|(const|let|var)\s+[\w$]+\s*=|def\s+\w+|fn\s+\w+|pub\s+fn\s+\w+|struct\s+\w+|impl\b[^{]*|interface\s+\w+|type\s+\w+\s*=|[\w$]+\s*:\s*(async\s+)?function|window\.[\w$.]+\s*=)/;
  text.split("\n").forEach((l, i) => {
    if (re.test(l)) out.push(`${String(i + 1).padStart(5)}  ${l.trim().slice(0, 140)}`);
  });
  return out.slice(0, 200).join("\n") || "(no definitions found)";
}

const READ_TOOLS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List files and folders in a directory of the project.",
      parameters: { type: "object", properties: { path: { type: "string", description: "Directory relative to project root, '.' for root" } }, required: ["path"] },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file. Returns numbered lines. Use start_line/end_line for big files.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, start_line: { type: "integer" }, end_line: { type: "integer" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_code",
      description:
        "Search project files (ripgrep). query is a regex (set literal=true for plain text). glob limits files, e.g. '*.ts' or 'src/**/*.py'. context=N shows N lines around each hit. Returns file:line: text.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" }, glob: { type: "string" }, context: { type: "integer" }, literal: { type: "boolean" }, ignore_case: { type: "boolean" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "git_diff",
      description: "Show uncommitted changes in the project (git diff).",
      parameters: { type: "object", properties: {} },
    },
  },
];

const EDIT_TOOLS: ToolDef[] = [
  {
    type: "function",
    function: {
      name: "edit_file",
      description:
        "Replace an exact piece of text in a file. old_text must match the file exactly (including indentation) and appear exactly once — include a few surrounding lines to make it unique. The user reviews the change.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" }, replace_all: { type: "boolean", description: "replace every occurrence (e.g. renaming)" } },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_file",
      description:
        "Create a NEW file with the given content. To change a file that already exists, use edit_file / multi_edit. Replacing a whole existing file needs overwrite=true (and reading it first). The user reviews the change.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" }, overwrite: { type: "boolean", description: "replace an existing file completely" } },
        required: ["path", "content"],
      },
    },
  },
];

const RUN_TOOL: ToolDef = {
  type: "function",
  function: {
    name: "run_command",
    description:
      "Run a shell command in the project folder (build, tests, linters, scripts). The user must approve it. Not interactive: no prompts, no editors, no servers that never exit.",
    parameters: {
      type: "object",
      properties: { command: { type: "string" }, timeout_seconds: { type: "integer", description: "default 180" } },
      required: ["command"],
    },
  },
};

const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolDef => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

/** Look at the result in a real (hidden) browser: screenshots, console errors, clicking, typing. */
const BROWSER_TOOLS: ToolDef[] = [
  fn(
    "browser_open",
    "Open a page in a hidden browser and look at it. Returns the title, console errors, failed requests and a screenshot. Use http://localhost:PORT for a running dev server, or file:///absolute/path/index.html for plain HTML files.",
    { url: { type: "string" }, width: { type: "integer", description: "viewport width, default 1280 (use 390 to check mobile)" }, height: { type: "integer" } },
    ["url"],
  ),
  fn("browser_screenshot", "Screenshot the current page again (after changes or interaction).", {
    full_page: { type: "boolean", description: "whole scrollable page instead of the visible part" },
    selector: { type: "string", description: "only this element (CSS selector)" },
  }),
  fn("browser_click", "Click an element on the current page, by CSS selector or by its visible text. Returns what changed (URL, errors).", {
    selector: { type: "string" },
    text: { type: "string", description: "visible text of a button/link, e.g. 'Add task'" },
  }),
  fn(
    "browser_type",
    "Type text into an input/textarea on the current page (replaces its value). submit=true presses Enter afterwards.",
    { selector: { type: "string" }, text: { type: "string" }, submit: { type: "boolean" } },
    ["selector", "text"],
  ),
  fn("browser_read", "Read the visible text of the current page or of one element. Cheaper than a screenshot when you only need text.", {
    selector: { type: "string" },
  }),
  fn(
    "browser_eval",
    "Run JavaScript in the current page and return the result, e.g. to check state: `document.querySelectorAll('li').length` or `JSON.stringify(localStorage)`.",
    { code: { type: "string" } },
    ["code"],
  ),
  fn("browser_console", "New console messages, uncaught errors and failed/404 requests since the last check."),
];

/** Dev servers and watchers that keep running in the background. */
const SERVER_TOOLS: ToolDef[] = [
  fn(
    "start_server",
    "Start a long-running command in the background, e.g. `npm run dev` or `python3 -m http.server 8000`. Waits until it prints its URL (or ready_text) and returns that and the first output. The user approves it. Use run_command for things that finish on their own.",
    { command: { type: "string" }, name: { type: "string", description: "short name, default 'dev'" }, ready_text: { type: "string", description: "text that means it is ready, if it prints no URL" } },
    ["command"],
  ),
  fn("server_output", "New output of a background server since the last check (build errors, requests, crashes).", { name: { type: "string" } }),
  fn("stop_server", "Stop a background server.", { name: { type: "string" } }),
];

/** Project-wide checks and workflow helpers. */
const WORKFLOW_TOOLS: ToolDef[] = [
  fn(
    "check_project",
    "Check the whole project for errors: detects the project type and runs its type checker / linter / build (npm/pnpm/yarn scripts, tsc, cargo check, python compile + ruff, go vet …). tests=true also runs the test suite. The user approves it. Use it after changing code.",
    { tests: { type: "boolean" } },
  ),
  fn(
    "find_files",
    "Find files by name/path pattern (glob), e.g. '**/*.test.ts', 'src/**/Login*', '*.css'.",
    { pattern: { type: "string" } },
    ["pattern"],
  ),
  fn(
    "multi_edit",
    "Several edit_file changes to ONE file at once (applied in order, reviewed together). Each old_text must be unique in the file at that moment.",
    {
      path: { type: "string" },
      edits: { type: "array", items: { type: "object", properties: { old_text: { type: "string" }, new_text: { type: "string" } }, required: ["old_text", "new_text"] } },
    },
    ["path", "edits"],
  ),
  fn(
    "update_plan",
    "Your to-do list for this task (shown to the user). Start a multi-step task by writing it with steps (2-8 short steps). Then, EVERY time you finish a step, tick it right away with done=[step number] — e.g. done=[2] — without rewriting the list. Use steps again only to change the plan.",
    {
      steps: { type: "array", description: "the whole list (to create or change the plan)", items: { type: "object", properties: { text: { type: "string" }, done: { type: "boolean" } }, required: ["text", "done"] } },
      done: { type: "array", description: "numbers (1-based) of steps that are finished now", items: { type: "integer" } },
    },
  ),
];

/** Talk to the user instead of guessing. */
const ASK_TOOL = fn(
  "ask_user",
  "Ask the user a question and wait for the answer. Use it when the request is ambiguous or a real decision is theirs (which approach, which library, what it should look like) — instead of guessing. Give 2-4 short options; the user can also type their own answer. Don't ask about things you can find out yourself by reading the code.",
  {
    question: { type: "string" },
    options: { type: "array", items: { type: "object", properties: { label: { type: "string" }, description: { type: "string" } }, required: ["label"] } },
    multi_select: { type: "boolean", description: "the user may pick several options" },
  },
  ["question", "options"],
);

/** Plan mode: present the plan for approval. */
const EXIT_PLAN_TOOL = fn(
  "exit_plan_mode",
  "You are in plan mode. When your research is done, call this with your plan (markdown: goal, files to change and how, steps, how you will verify). The user approves it (you then switch to agent mode and implement it) or sends feedback to plan again.",
  { plan: { type: "string" } },
  ["plan"],
);

const GIT_TOOLS: ToolDef[] = [
  fn("git_status", "Current branch, changed/untracked files and the last commits."),
  fn("git_log", "Recent commits (one line each). path limits it to one file.", { count: { type: "integer" }, path: { type: "string" } }),
  fn(
    "git_commit",
    "Commit changes. files: paths to stage (default: all changes). message: a good commit message (summary line ≤ 72 chars, optional body). The user approves it.",
    { message: { type: "string" }, files: { type: "array", items: { type: "string" } } },
    ["message"],
  ),
];

const SUBAGENT_TOOL = fn(
  "run_subagent",
  "Give a self-contained sub-task to a helper agent that has its own fresh memory and returns a short report. ONLY use this when the user explicitly asked for a subagent/helper. kind=research: it only reads (code, browser, web) and reports findings. kind=worker: it may also edit files and run checks (the user still reviews). Write the task so it can be done without your conversation: name files, goals and what to report back.",
  { task: { type: "string" }, kind: { type: "string", enum: ["research", "worker"] } },
  ["task"],
);

/* approvals */
const waiting = new Map<string, (r: { ok: boolean; always?: boolean }) => void>();

/**
 * Ask the user before a command / server / internet page. Skipped in Auto mode and for commands the
 * user marked "Always allow" — but dangerous commands ALWAYS ask. Returns true when allowed.
 */
async function approve(itemId: string, command: string, ask: string, summary?: string, isCommand = false): Promise<boolean> {
  const st = useCode.getState();
  const danger = isCommand ? dangerOf(command) : null;
  const free = !danger && (st.perm === "auto" || (isCommand && !!st.root && isAllowed(st.root, command)));
  if (free) {
    patchItem(itemId, { command, ask, summary: summary ?? command, status: "running" });
    return true;
  }
  patchItem(itemId, { command, ask, summary: summary ?? command, status: "pending", danger: danger ?? undefined, allowable: isCommand && !danger });
  needsYou("NiceAI needs your OK", `${ask}: ${command}`);
  const d = await awaitDecision(itemId);
  if (!d.ok) {
    patchItem(itemId, { status: "skipped" });
    return false;
  }
  if (d.always && isCommand && st.root) {
    const p = allowCommand(st.root, command);
    patchItem(itemId, { summary: `${summary ?? command}  ·  always allowed: ${p} …` });
  }
  patchItem(itemId, { status: "running" });
  return true;
}

/** Ping the user when NiceAI is in the background and something waits for them. */
function needsYou(title: string, body: string) {
  notify(title, body);
}

export function decide(itemId: string, ok: boolean, always = false) {
  const resolver = waiting.get(itemId);
  if (resolver) {
    resolver({ ok, always });
    waiting.delete(itemId);
    return;
  }
  // Fallback: if the session was reloaded while a tool was pending, handle directly
  const st = useCode.getState();
  const it = st.items.find((i) => i.id === itemId);
  if (!it || it.kind !== "tool") return;
  if (!ok) {
    patchItem(itemId, { status: it.diff ? "rejected" : "skipped" });
    return;
  }
  if (it.command !== undefined || it.name === "run_command") {
    void rerunCommand(itemId);
  }
}

/** Run (or re-run) a command tool card directly in the project folder. */
export async function rerunCommand(itemId: string) {
  const st = useCode.getState();
  const it = st.items.find((i) => i.id === itemId);
  if (!it || it.kind !== "tool" || !st.root) return;
  const cmd = it.command ?? String(it.args?.command ?? "");
  if (!cmd.trim()) return;
  patchItem(itemId, { status: "running" });
  try {
    const r = await fsApi.shell(st.root, cmd, 180);
    const out = tail(stripAnsi(r.output), 8000);
    patchItem(itemId, { status: r.code === 0 && !r.timed_out ? "done" : "error", output: out, exitCode: r.code });
    useCode.setState({ gitTick: Date.now(), treeTick: Date.now() });
  } catch (e) {
    patchItem(itemId, { status: "error", output: String(e), exitCode: 1 });
  }
}
function awaitDecision(itemId: string): Promise<{ ok: boolean; always?: boolean }> {
  return new Promise((resolve) => waiting.set(itemId, resolve));
}

/* questions (ask_user) and plan approval (exit_plan_mode) */
const answers = new Map<string, (r: { answer: string | null; approve?: boolean }) => void>();
/** The user answered an ask_user question (null = skipped). */
export function answerQuestion(itemId: string, answer: string | null) {
  answers.get(itemId)?.({ answer });
  answers.delete(itemId);
}
/** The user approved the plan, or sent it back with feedback. */
export function reviewPlan(itemId: string, approve: boolean, feedback = "") {
  answers.get(itemId)?.({ answer: feedback, approve });
  answers.delete(itemId);
}
const awaitAnswer = (itemId: string) => new Promise<{ answer: string | null; approve?: boolean }>((r) => answers.set(itemId, r));

function patchItem(id: string, p: Partial<Item>) {
  useCode.setState((s) => ({ items: s.items.map((i) => (i.id === id ? ({ ...i, ...p } as Item) : i)) }));
  persistSession();
}
function pushItem(i: Item) {
  useCode.setState((s) => ({ items: [...s.items, i] }));
  persistSession();
}

const numbered = (text: string, start = 1) =>
  text
    .split("\n")
    .map((l, i) => `${String(start + i).padStart(4)}  ${l}`)
    .join("\n");

/**
 * Replace old→new in text, tolerant of the small copy mistakes local models make:
 * 1) exact match, 2) line-number prefixes from read_file removed, 3) line-by-line match that
 * ignores leading/trailing spaces (new text is re-indented to fit). Must match exactly one place.
 */
export function applyEdit(text: string, oldT: string, newT: string): string {
  const exact = countOccurrences(text, oldT);
  if (exact === 1) return text.replace(oldT, () => newT);
  if (exact > 1) throw new Error(`old_text matches ${exact} places. Include more surrounding lines so it is unique.`);

  // 2) the model copied "  533  code" lines from read_file
  const numbered = /^ *\d+ {2}/;
  const oldLines0 = oldT.split("\n");
  if (oldLines0.filter((l) => l.trim()).every((l) => numbered.test(l))) {
    const stripped = oldLines0.map((l) => l.replace(numbered, "")).join("\n");
    const n = countOccurrences(text, stripped);
    if (n === 1) return text.replace(stripped, () => newT.split("\n").map((l) => l.replace(numbered, "")).join("\n"));
    oldT = stripped;
    newT = newT.split("\n").map((l) => l.replace(numbered, "")).join("\n");
  }

  // 3) whitespace-tolerant, line by line
  const fileLines = text.split("\n");
  let oldLines = oldT.split("\n");
  while (oldLines.length && !oldLines[0].trim()) oldLines = oldLines.slice(1);
  while (oldLines.length && !oldLines[oldLines.length - 1].trim()) oldLines = oldLines.slice(0, -1);
  if (!oldLines.length) throw new Error("old_text is empty.");
  const norm = (l: string) => l.trim().replace(/\s+/g, " ");
  const target = oldLines.map(norm);
  const hits: number[] = [];
  for (let i = 0; i + target.length <= fileLines.length; i++) {
    let ok = true;
    for (let j = 0; j < target.length; j++) {
      if (norm(fileLines[i + j]) !== target[j]) {
        ok = false;
        break;
      }
    }
    if (ok) hits.push(i);
  }
  if (hits.length === 1) {
    const at = hits[0];
    const indentOf = (l: string) => l.match(/^[ \t]*/)![0];
    const fileIndent = indentOf(fileLines[at]);
    const modelIndent = indentOf(oldLines[0]);
    // shift every new line by the same amount the model's indentation was off
    const delta = fileIndent.length - modelIndent.length;
    const unit = fileIndent.includes("\t") ? "\t" : " ";
    const reindent = (l: string) => {
      if (!l.trim() || delta === 0) return l;
      if (delta > 0) return unit.repeat(delta) + l;
      const lead = l.match(/^[ \t]*/)![0].length;
      return l.slice(Math.min(lead, -delta));
    };
    const newLines = newT.split("\n").map(reindent);
    return [...fileLines.slice(0, at), ...newLines, ...fileLines.slice(at + target.length)].join("\n");
  }
  if (hits.length > 1) throw new Error(`old_text matches ${hits.length} places (ignoring spaces). Include more surrounding lines so it is unique.`);

  // not found: show the model the real lines around its first line so it can copy them
  const first = norm(oldLines[0]);
  const near = fileLines.findIndex((l) => norm(l) === first || (first.length > 8 && norm(l).includes(first)));
  if (near >= 0) {
    const from = Math.max(0, near - 2);
    const snippet = fileLines.slice(from, near + oldLines.length + 3).map((l, k) => `${String(from + k + 1).padStart(5)}| ${l}`).join("\n");
    throw new Error(`old_text was not found as a whole. Your first line exists at line ${near + 1}, but the following lines differ. The real lines are (copy WITHOUT the "N| " prefix):\n${snippet}`);
  }
  throw new Error("old_text was not found in the file (even ignoring spaces). Use read_file or search_code to find the exact current text, then copy it.");
}

function countOccurrences(hay: string, needle: string) {
  if (!needle) return 0;
  let n = 0;
  let i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) {
    n++;
    i += needle.length;
  }
  return n;
}

/* ---------------- workflow helpers ---------------- */

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r(?!\n)/g, "\n");
const LOCAL_URL_RE = /(https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?[^\s"'<>)]*)/;

/** Which checks fit this project (first match per ecosystem). Returns shell snippets with labels. */
async function detectChecks(root: string, tests: boolean): Promise<{ label: string; cmd: string }[]> {
  const has = (p: string) => fsApi.exists(root, p).catch(() => false);
  const checks: { label: string; cmd: string }[] = [];
  if (await has("package.json")) {
    let scripts: Record<string, string> = {};
    try {
      scripts = JSON.parse(await fsApi.read(root, "package.json")).scripts ?? {};
    } catch {
      /* broken package.json shows up when a script runs */
    }
    const pm = (await has("pnpm-lock.yaml")) ? "pnpm" : (await has("yarn.lock")) ? "yarn" : (await has("bun.lockb")) || (await has("bun.lock")) ? "bun" : "npm";
    const run = (s: string) => (pm === "npm" ? `npm run -s ${s}` : `${pm} run ${s}`);
    const tc = ["typecheck", "type-check", "check-types", "tsc"].find((k) => scripts[k]);
    if (tc) checks.push({ label: "typecheck", cmd: run(tc) });
    else if (await has("tsconfig.json")) checks.push({ label: "typecheck", cmd: "npx --no-install tsc --noEmit" });
    if (scripts.lint) checks.push({ label: "lint", cmd: run("lint") });
    if (!tc && scripts.build) checks.push({ label: "build", cmd: run("build") });
    if (tests && scripts.test) checks.push({ label: "test", cmd: pm === "npm" ? "npm test --silent" : `${pm} test` });
  }
  if (await has("Cargo.toml")) {
    checks.push({ label: "cargo check", cmd: "cargo check --all-targets --message-format short" });
    if (tests) checks.push({ label: "cargo test", cmd: "cargo test 2>&1 | tail -n 60" });
  } else if (await has("src-tauri/Cargo.toml")) {
    checks.push({ label: "cargo check", cmd: "cd src-tauri && cargo check --message-format short" });
  }
  if ((await has("pyproject.toml")) || (await has("requirements.txt")) || (await has("setup.py")) || (await fsApi.search(root, "^import |^from .* import ", 1).catch(() => [])).some((h) => h.path.endsWith(".py"))) {
    checks.push({ label: "python syntax", cmd: "python3 -m compileall -q -x '(\\.venv|venv|node_modules|\\.git)' . && echo ok" });
    checks.push({ label: "ruff", cmd: "command -v ruff >/dev/null && ruff check --output-format concise . || echo '(ruff not installed, skipped)'" });
    if (tests) checks.push({ label: "pytest", cmd: "python3 -m pytest -q -x 2>&1 | tail -n 40" });
  }
  if (await has("go.mod")) {
    checks.push({ label: "go vet", cmd: "go vet ./... && go build ./..." });
    if (tests) checks.push({ label: "go test", cmd: "go test ./... 2>&1 | tail -n 40" });
  }
  if (!checks.length && (await has("Makefile"))) {
    const mk = await fsApi.read(root, "Makefile").catch(() => "");
    for (const tgt of ["check", "lint", ...(tests ? ["test"] : [])]) if (new RegExp(`^${tgt}:`, "m").test(mk)) checks.push({ label: `make ${tgt}`, cmd: `make ${tgt}` });
  }
  return checks;
}

/** Background servers the agent started: output offset + detected URL per name. */
const servers = new Map<string, { next: number; url?: string }>();

async function serverOutput(name: string): Promise<{ text: string; running: boolean; exit: number | null }> {
  const s = servers.get(name);
  const r = await invoke<{ text: string; next: number; running: boolean; exit_code: number | null }>("proc_output", { name, since: s?.next ?? 0 });
  servers.set(name, { ...(s ?? {}), next: r.next });
  return { text: stripAnsi(r.text), running: r.running, exit: r.exit_code };
}

const tail = (s: string, n = 4000) => (s.length > n ? "…" + s.slice(-n) : s);

/** glob → RegExp for find_files ("**" = any folders, "*" = within one name). */
function globRe(glob: string): RegExp {
  let g = glob.trim().replace(/^\.\//, "");
  if (!g.includes("/")) g = "**/" + g;
  const re = g
    .split("")
    .map((c, i, a) => {
      if (c === "*") return a[i + 1] === "*" ? "" : a[i - 1] === "*" ? "(?:.*/)?" : "[^/]*";
      if (c === "?") return "[^/]";
      return /[.+^${}()|[\]\\]/.test(c) ? "\\" + c : c;
    })
    .join("")
    .replace(/\(\?:\.\*\/\)\?\//g, "(?:.*/)?");
  return new RegExp("^" + re + "$", "i");
}

/** What the agent last saw of each file (read or written) — to refuse edits on files changed behind its back. */
const seen = new Map<string, string>();
/** Files read since the history was last tidied/compacted (their content is still in the model's memory). */
const readSince = new Set<string>();
/** The user message of the running task: its checkpoint collects file contents before the first change. */
let turnId: string | null = null;

function checkpointFile(path: string, before: string | null) {
  if (!turnId) return;
  const it = useCode.getState().items.find((i) => i.id === turnId);
  if (!it || it.kind !== "user") return;
  if (it.checkpoint && path in it.checkpoint) return;
  patchItem(turnId, { checkpoint: { ...(it.checkpoint ?? {}), [path]: before } } as Partial<Item>);
}

/** Refuse to edit a file that changed on disk since the agent last read or wrote it. */
function staleCheck(path: string, current: string) {
  const last = seen.get(path);
  if (last !== undefined && last !== current)
    throw new Error(`${path} changed on disk since you last read it (the user or another program edited it). Read it again with read_file, then redo your edit on the current text.`);
}

/** Show the diff, wait for the user (unless the permission mode allows edits), write the file. Shared by edit_file/create_file/multi_edit. */
async function reviewAndWrite(root: string, itemId: string, p: string, before: string, after: string, exists: boolean, label?: string): Promise<string> {
  const st = useCode.getState();
  const auto = st.perm !== "ask";
  patchItem(itemId, {
    summary: label ?? `${exists ? "Edit" : "Create"} ${p}`,
    diff: { path: p, before, after, isNew: !exists },
    status: auto ? "accepted" : "pending",
  });
  if (!auto) {
    needsYou("NiceAI wants to change a file", `${exists ? "Edit" : "Create"} ${p}`);
    const d = await awaitDecision(itemId);
    if (!d.ok) {
      patchItem(itemId, { status: "rejected" });
      return "The user REJECTED this change. Do not apply it. Ask what they want instead (ask_user), or try a different approach.";
    }
    patchItem(itemId, { status: "accepted" });
  }
  checkpointFile(p, exists ? before : null);
  await fsApi.write(root, p, after);
  seen.set(p, after);
  reloadIfOpen(p);
  useCode.setState({ gitTick: Date.now(), treeTick: exists ? useCode.getState().treeTick : Date.now() });
  const syntax = await syntaxCheck(root, p, after).catch(() => "");
  return `${exists ? "Edited" : "Created"} ${p} successfully.${syntax ? "\n\n" + syntax : ""}`;
}

/** Text the agent gets back after a browser action: where it is now + any new errors. */
function pageReport(info: { url: string; title: string; logs: string[] }, head: string): string {
  const errs = info.logs.filter((l) => !l.startsWith("[page 2") && !l.startsWith("[page 3"));
  return `${head}\nNow at: ${info.url}${info.title ? ` — "${info.title}"` : ""}\n${errs.length ? `Console/network (${errs.length}):\n${errs.slice(-25).join("\n")}` : "No console errors or failed requests."}`;
}

/** Attach a page screenshot to the tool result (the model sees it) and show it in the chat. */
async function lookAt(itemId: string, text: string, summary: string, img?: string): Promise<string> {
  const vision = !!useStore.getState().engines.chat?.vision;
  if (vision) {
    const url = img ?? (await screenshot());
    pendingImages.push({ path: "browser", url });
    patchItem(itemId, { summary, image: url });
    return text;
  }
  // no vision part loaded: give the model the page text instead
  patchItem(itemId, { summary });
  return `${text}

Visible text (this model cannot see images):
${await readText(undefined, 3000)}`;
}

async function execTool(root: string, name: string, args: Record<string, unknown>, itemId: string): Promise<string> {
  const str = (k: string) => String(args[k] ?? "");
  switch (name) {
    case "list_files": {
      const p = str("path") || ".";
      const entries = await fsApi.list(p === "." ? root : `${root}/${p.replace(/^\.\//, "")}`);
      const hide = new Set([".git", "node_modules", "target", "__pycache__", ".venv", "dist", "build"]);
      const lines = entries.filter((e) => !hide.has(e.name)).map((e) => (e.dir ? `${e.name}/` : `${e.name}  (${e.size} B)`));
      patchItem(itemId, { summary: `Listed ${p} (${lines.length})` });
      return lines.join("\n") || "(empty)";
    }
    case "read_file": {
      const p = str("path");
      const text = await fsApi.read(root, p);
      seen.set(p, text);
      readSince.add(p);
      const all = text.split("\n");
      const s = Math.max(1, Number(args.start_line) || 1);
      const e = Math.min(all.length, Number(args.end_line) || s + 499);
      const part = all.slice(s - 1, e).join("\n");
      patchItem(itemId, { summary: `Read ${p}${s > 1 || e < all.length ? ` (lines ${s}–${e} of ${all.length})` : ` (${all.length} lines)`}` });
      let out = numbered(part, s);
      if (e < all.length) out += `\n… (${all.length - e} more lines; use start_line=${e + 1})`;
      return out;
    }
    case "search_code": {
      const q = str("query");
      const a = ["-n", "--no-heading", "--color=never", "-m", "30", "--max-columns", "220", "--max-columns-preview"];
      if (args.literal) a.push("-F");
      if (args.ignore_case) a.push("-i");
      else a.push("-S");
      const ctxN = Math.min(8, Math.max(0, Number(args.context) || 0));
      if (ctxN) a.push("-C", String(ctxN));
      if (str("glob")) a.push("-g", str("glob"));
      a.push("--", q, ".");
      const r = await fsApi.prog(root, "rg", a, 30).catch(() => null);
      if (!r || (r.code !== 0 && r.code !== 1)) {
        // no ripgrep (or a bad regex): simple search
        const hits = await fsApi.search(root, q, 60);
        patchItem(itemId, { summary: `Searched "${q}" (${hits.length} hits)` });
        return (r && r.code === 2 ? `(regex error: ${r.output.trim().slice(0, 200)} — plain search used)\n` : "") + (hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join("\n") || "No matches.");
      }
      const lines = r.output.split("\n").filter(Boolean).map((l) => l.replace(/^\.\//, ""));
      const hits = lines.filter((l) => /^[^:]+:\d+:/.test(l)).length;
      patchItem(itemId, { summary: `Searched "${q}"${args.glob ? ` in ${str("glob")}` : ""} (${hits} hits)` });
      const out = lines.join("\n");
      return (out.length > 14000 ? out.slice(0, 14000) + "\n…(more hits — narrow the search with glob)" : out) || "No matches.";
    }
    case "view_image": {
      const p = str("path");
      if (!IMAGE_EXT.test(p)) throw new Error("Not an image file (png, jpg, webp, gif, bmp).");
      if (!useStore.getState().engines.chat?.vision) throw new Error("The loaded model has no vision part (mmproj), so it cannot see images.");
      const bytes = await fsApi.readBytes(root, p);
      const ext = p.split(".").pop()!.toLowerCase();
      const mime = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
      const url = await imageToDataUrl(new Blob([bytes], { type: mime }), 1024);
      pendingImages.push({ path: p, url });
      patchItem(itemId, { summary: `Looked at ${p}`, image: url });
      return `Image ${p}:`;
    }
    case "file_outline": {
      const p = str("path");
      const text = await fsApi.read(root, p);
      const o = outline(text);
      patchItem(itemId, { summary: `Outline of ${p} (${text.split("\n").length} lines)` });
      return `${p} — ${text.split("\n").length} lines\n${o}`;
    }
    case "git_diff": {
      const r = await git(root, "diff", "--stat", "HEAD");
      const d = await git(root, "diff", "HEAD");
      patchItem(itemId, { summary: "Looked at uncommitted changes" });
      return (r.output + "\n" + d.output).slice(0, 20000) || "No changes.";
    }
    case "edit_file":
    case "create_file": {
      const p = str("path");
      const exists = await fsApi.exists(root, p);
      const before = exists ? await fsApi.read(root, p) : "";
      let after: string;
      if (name === "edit_file") {
        if (!exists) throw new Error(`${p} does not exist. Use create_file for new files.`);
        staleCheck(p, before);
        if (args.replace_all) {
          const o = str("old_text");
          const n = before.split(o).length - 1;
          if (!o || !n) throw new Error("old_text was not found in the file.");
          after = before.split(o).join(realText(str("new_text"), "new_text"));
        } else after = applyEdit(before, str("old_text"), realText(str("new_text"), "new_text"));
      } else {
        after = realText(str("content"), "content");
        if (exists) {
          if (after === before) {
            patchItem(itemId, { summary: `${p} is already up to date` });
            return `${p} already exists with exactly this content — nothing to do. Continue with the next step.`;
          }
          // the agent forgot (e.g. after compacting) that it already wrote this file: don't let it rewrite blindly
          if (!args.overwrite && !readSince.has(p))
            throw new Error(
              `${p} already exists (${before.split("\n").length} lines) — it was written earlier. Do NOT recreate it. To change it: read_file it, then use edit_file / multi_edit for the parts that must change. Only if the whole file really must be replaced, read it first and call create_file with overwrite=true.`,
            );
        }
      }
      return reviewAndWrite(root, itemId, p, before, after, exists);
    }
    case "multi_edit": {
      const p = str("path");
      if (!(await fsApi.exists(root, p))) throw new Error(`${p} does not exist. Use create_file for new files.`);
      const edits = Array.isArray(args.edits) ? (args.edits as { old_text?: string; new_text?: string }[]) : [];
      if (!edits.length) throw new Error("edits is empty.");
      const before = await fsApi.read(root, p);
      staleCheck(p, before);
      let after = before;
      edits.forEach((e, i) => {
        try {
          after = applyEdit(after, String(e.old_text ?? ""), realText(String(e.new_text ?? ""), "new_text"));
        } catch (err) {
          throw new Error(`edit ${i + 1} of ${edits.length}: ${(err as Error).message}\nNothing was changed.`);
        }
      });
      return reviewAndWrite(root, itemId, p, before, after, true, `Edit ${p} (${edits.length} changes)`);
    }
    case "run_command": {
      const cmd = str("command");
      if (!(await approve(itemId, cmd, "Run", undefined, true))) return "The user did NOT allow this command. Don't run it again; continue without it or ask the user.";
      const r = await fsApi.shell(root, cmd, Number(args.timeout_seconds) || 180);
      const out = tail(stripAnsi(r.output), 8000);
      patchItem(itemId, { output: out, exitCode: r.code });
      useCode.setState({ gitTick: Date.now(), treeTick: Date.now() });
      return `exit code: ${r.timed_out ? "timeout" : r.code}\n${out || "(no output)"}`;
    }
    case "check_project": {
      const checks = await detectChecks(root, !!args.tests);
      if (!checks.length) {
        patchItem(itemId, { summary: "No build/lint checks found" });
        return "No type checker, linter or build script found for this project. For web pages, verify with browser_open (e.g. file:///…/index.html or the dev server URL); otherwise run the program with run_command.";
      }
      const cmd = checks.map((c) => `echo "### ${c.label}"; ${c.cmd}; echo "### exit $?"`).join("; ");
      const shown = checks.map((c) => c.cmd).join("  &&  ");
      if (!(await approve(itemId, shown, "Run", `Check project: ${checks.map((c) => c.label).join(", ")}`, true))) return "The user did not allow the checks. Continue without them or ask.";
      const r = await fsApi.shell(root, cmd, 600);
      const out = stripAnsi(r.output);
      // per-check verdicts so the model sees at a glance what failed
      const parts = out.split(/^### /m).filter(Boolean);
      const verdicts: string[] = [];
      for (let i = 0; i < parts.length - 1; i += 2) {
        const label = parts[i].split("\n")[0].trim();
        const body = parts[i].split("\n").slice(1).join("\n").trim();
        const code = Number(parts[i + 1].match(/^exit (\d+)/)?.[1] ?? "1");
        verdicts.push(`## ${label}: ${code === 0 ? "OK" : `FAILED (exit ${code})`}\n${code === 0 ? tail(body, 400) : tail(body, 5000)}`);
      }
      const failed = verdicts.filter((v) => v.includes(": FAILED")).length;
      patchItem(itemId, { output: tail(out, 8000), exitCode: failed ? 1 : 0, summary: `Checked project: ${failed ? `${failed} of ${checks.length} failed` : `all ${checks.length} OK`}` });
      return (verdicts.join("\n\n") || tail(out, 6000)) + (failed ? "\n\nFix these errors, then run check_project again." : "");
    }
    case "find_files": {
      const pat = str("pattern");
      const re = globRe(pat);
      const all = await fsApi.tree(root, 20000);
      const hits = all.filter((f) => re.test(f));
      patchItem(itemId, { summary: `Found ${hits.length} files for ${pat}` });
      return hits.slice(0, 200).join("\n") + (hits.length > 200 ? `\n…(${hits.length - 200} more)` : "") || "No files match.";
    }
    case "update_plan": {
      let steps = useCode.getState().plan.map((x) => ({ ...x }));
      if (Array.isArray(args.steps) && args.steps.length) {
        steps = args.steps.map((x) => ({ text: String((x as PlanStep).text ?? "").slice(0, 140), done: !!(x as PlanStep).done })).filter((x) => x.text);
      }
      const ticks = (Array.isArray(args.done) ? args.done : typeof args.done === "number" ? [args.done] : []).map(Number).filter((n) => Number.isInteger(n));
      if (!steps.length) throw new Error("There is no plan yet. Write it first with steps=[{text, done:false}, …].");
      const bad = ticks.filter((n) => n < 1 || n > steps.length);
      if (bad.length) throw new Error(`Step ${bad.join(", ")} does not exist — the plan has ${steps.length} steps.`);
      for (const n of ticks) steps[n - 1].done = true;
      useCode.setState({ plan: steps });
      const done = steps.filter((x) => x.done).length;
      const next = steps.findIndex((x) => !x.done);
      patchItem(itemId, {
        summary: ticks.length && !(Array.isArray(args.steps) && args.steps.length) ? `Done: ${ticks.map((n) => steps[n - 1].text).join(", ")} (${done}/${steps.length})` : `Plan: ${done}/${steps.length} done`,
        output: steps.map((x, i) => `${x.done ? "✓" : "○"} ${i + 1}. ${x.text}`).join("\n"),
      });
      return `Plan: ${done}/${steps.length} done.${next >= 0 ? ` Next: step ${next + 1} "${steps[next].text}".` : " All steps are done."}`;
    }
    case "start_server": {
      const cmd = str("command");
      const nm = (str("name") || "dev").replace(/[^\w-]/g, "").slice(0, 24) || "dev";
      if (!(await approve(itemId, cmd, "Start", `Start server "${nm}": ${cmd}`, true))) return "The user did not allow starting this server.";
      await invoke("proc_start", { name: nm, cwd: root, command: cmd });
      servers.set(nm, { next: 0 });
      const ready = str("ready_text");
      let out = "";
      let url: string | undefined;
      const t0 = Date.now();
      while (Date.now() - t0 < 60000) {
        await new Promise((r) => setTimeout(r, 500));
        const o = await serverOutput(nm);
        out += o.text;
        url = out.match(LOCAL_URL_RE)?.[1]?.replace("0.0.0.0", "localhost");
        if (!o.running) {
          patchItem(itemId, { output: tail(out, 6000), exitCode: o.exit });
          return `The server stopped right away (exit ${o.exit}). Output:\n${tail(out, 5000)}`;
        }
        if (url || (ready && out.includes(ready))) break;
      }
      servers.set(nm, { ...servers.get(nm)!, url });
      patchItem(itemId, { output: tail(out, 6000), summary: `Server "${nm}" running${url ? ` at ${url}` : ""}` });
      return `Server "${nm}" is running in the background${url ? ` at ${url} — open it with browser_open` : " (no URL seen yet; check server_output)"}.\nFirst output:\n${tail(out, 3000)}`;
    }
    case "server_output": {
      const nm = str("name") || [...servers.keys()].pop() || "dev";
      const o = await serverOutput(nm);
      patchItem(itemId, { summary: `Output of "${nm}"${o.running ? "" : ` (stopped, exit ${o.exit})`}`, output: tail(o.text, 6000) });
      return `${o.running ? "running" : `STOPPED (exit ${o.exit})`}\n${tail(o.text, 6000) || "(no new output)"}`;
    }
    case "stop_server": {
      const nm = str("name") || [...servers.keys()].pop() || "dev";
      const ok = await invoke<boolean>("proc_stop", { name: nm });
      servers.delete(nm);
      patchItem(itemId, { summary: ok ? `Stopped "${nm}"` : `No server "${nm}"` });
      return ok ? `Stopped "${nm}".` : `There is no server named "${nm}".`;
    }
    case "browser_open": {
      let url = str("url").trim();
      if (!/^[a-z]+:/i.test(url)) url = url.startsWith("/") ? `file://${url}` : /^(localhost|127\.)/.test(url) ? `http://${url}` : `file://${root}/${url.replace(/^\.\//, "")}`;
      if (!isLocalUrl(url) && !(await approve(itemId, url, "Open", `Open ${url}`))) return "The user did not allow opening this internet page.";
      patchItem(itemId, { summary: `Opening ${url}`, status: "running" });
      const info = await openPage(url, Number(args.width) || undefined, Number(args.height) || undefined);
      return lookAt(itemId, pageReport(info, `Opened "${info.title || url}"`), `Opened ${info.url}`);
    }
    case "browser_screenshot": {
      const img = await screenshot({ fullPage: !!args.full_page, selector: str("selector") || undefined });
      const errs = await browserLogs(true);
      return lookAt(itemId, errs.length ? `New console/network messages:\n${errs.join("\n")}` : "Screenshot:", `Screenshot${args.selector ? ` of ${str("selector")}` : args.full_page ? " (full page)" : ""}`, img);
    }
    case "browser_click": {
      const r = await browserClick(str("selector") || undefined, str("text") || undefined);
      patchItem(itemId, { summary: `Clicked ${r.target}` });
      return pageReport(r.info, `Clicked ${r.target}.`) + "\nTake a browser_screenshot if you need to see the result.";
    }
    case "browser_type": {
      const r = await typeText(str("selector"), str("text"), !!args.submit);
      patchItem(itemId, { summary: `Typed into ${r.target}${args.submit ? " + Enter" : ""}` });
      return pageReport(r.info, `Typed "${str("text").slice(0, 80)}" into ${r.target}${args.submit ? " and pressed Enter" : ""}.`);
    }
    case "browser_read": {
      const t = await readText(str("selector") || undefined);
      patchItem(itemId, { summary: `Read page text${args.selector ? ` of ${str("selector")}` : ""}`, output: t });
      return t;
    }
    case "browser_eval": {
      const v = await evalJs(str("code"));
      const out = typeof v === "string" ? v : JSON.stringify(v, null, 1) ?? "undefined";
      patchItem(itemId, { summary: `Ran JS in page`, output: tail(out, 4000) });
      return tail(out, 6000);
    }
    case "browser_console": {
      const l = await browserLogs(true);
      patchItem(itemId, { summary: `Console: ${l.length} new messages`, output: l.join("\n") });
      return l.length ? l.join("\n") : "No new console messages or failed requests.";
    }
    case "ask_user": {
      const question = str("question").trim();
      const options = (Array.isArray(args.options) ? args.options : [])
        .map((o) => (typeof o === "string" ? { label: o } : { label: String((o as { label?: string }).label ?? ""), description: (o as { description?: string }).description }))
        .filter((o) => o.label)
        .slice(0, 6);
      if (!question) throw new Error("question is empty.");
      // the tool card becomes a question card
      useCode.setState((s) => ({ items: s.items.filter((i) => i.id !== itemId) }));
      const qid = uid();
      pushItem({ kind: "question", id: qid, question, options, multi: !!args.multi_select, status: "pending" });
      needsYou("NiceAI has a question", question);
      const r = await awaitAnswer(qid);
      if (r.answer === null) {
        patchItem(qid, { status: "skipped" } as Partial<Item>);
        return "The user skipped this question. Use your best judgement, and say what you assumed.";
      }
      patchItem(qid, { status: "answered", answer: r.answer } as Partial<Item>);
      return `The user answered: ${r.answer}`;
    }
    case "exit_plan_mode": {
      const plan = str("plan").trim();
      if (!plan) throw new Error("plan is empty.");
      useCode.setState((s) => ({ items: s.items.filter((i) => i.id !== itemId) }));
      const pid = uid();
      pushItem({ kind: "planreview", id: pid, plan, status: "pending" });
      needsYou("NiceAI has a plan for you", plan.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "") ?? "Plan ready");
      const r = await awaitAnswer(pid);
      if (r.approve) {
        patchItem(pid, { status: "approved" } as Partial<Item>);
        useCode.setState({ mode: "agent" });
        saveCodePrefs({ mode: "agent" });
        return "The user APPROVED the plan. You are now in agent mode with ALL tools: create_file / edit_file / multi_edit, run_command, check_project, start_server (dev servers — start them yourself, don't ask the user), browser_open / browser_screenshot / browser_click / browser_type / browser_eval / browser_console, git tools. Write the steps with update_plan, then implement the plan step by step and verify it.";
      }
      patchItem(pid, { status: "rejected", feedback: r.answer ?? "" } as Partial<Item>);
      return `The user wants changes to the plan: ${r.answer || "(no details)"}\nStay in plan mode: research more if needed, then call exit_plan_mode with the revised plan.`;
    }
    case "git_status": {
      const b = await git(root, "status", "--short", "--branch");
      const l = await git(root, "log", "--oneline", "-n", "5");
      patchItem(itemId, { summary: "Looked at git status" });
      if (b.code !== 0) return "This folder is not a git repository.";
      return `${b.output.trim() || "(clean)"}\n\nLast commits:\n${l.output.trim() || "(none)"}`;
    }
    case "git_log": {
      const n = Math.min(50, Math.max(1, Number(args.count) || 15));
      const a = ["log", "--oneline", "--decorate", "-n", String(n)];
      if (str("path")) a.push("--", str("path"));
      const r = await git(root, ...a);
      patchItem(itemId, { summary: `Read ${n} commits${args.path ? ` of ${str("path")}` : ""}` });
      return r.output.trim() || "(no commits)";
    }
    case "git_commit": {
      const msg = str("message").trim();
      if (!msg) throw new Error("message is empty.");
      const files = Array.isArray(args.files) ? (args.files as unknown[]).map(String).filter(Boolean) : [];
      const shown = `git add ${files.length ? files.join(" ") : "-A"} && git commit -m "${msg.split("\n")[0]}"`;
      if (!(await approve(itemId, shown, "Commit", `Commit: ${msg.split("\n")[0]}`, true))) return "The user did not allow the commit.";
      const add = await git(root, "add", ...(files.length ? ["--", ...files] : ["-A"]));
      if (add.code !== 0) throw new Error(add.output.trim());
      const c = await git(root, "commit", "-m", msg);
      patchItem(itemId, { output: c.output.trim(), exitCode: c.code });
      useCode.setState({ gitTick: Date.now() });
      return c.code === 0 ? `Committed.\n${c.output.trim().split("\n")[0]}` : `Commit failed:\n${c.output.trim()}`;
    }
    case "run_subagent": {
      if (subDepth > 0) throw new Error("A subagent cannot start another subagent.");
      return runSubagent(root, str("task"), str("kind") === "worker" ? "worker" : "research", itemId);
    }
    case "web_search":
    case "fetch_url": {
      if (name === "fetch_url" && !isLocalUrl(str("url")) && !(await approve(itemId, str("url"), "Open", `Read ${str("url")}`))) return "The user did not allow opening this page.";
      patchItem(itemId, { summary: name === "web_search" ? `Searched the web: ${str("query")}` : `Read ${str("url")}`, status: "running" });
      return runTool(name, JSON.stringify(args), [], 6);
    }
    default: {
      if (isPcTool(name)) {
        const r = await runPcTool(name, args, ctrl?.signal);
        if (r.image) pendingImages.push({ path: "screen", url: r.image });
        patchItem(itemId, { summary: r.summary, image: r.image, status: r.denied ? "rejected" : "done", output: r.text.length > 6000 ? r.text.slice(0, 6000) + "…" : r.text });
        return r.text;
      }
      throw new Error(`Unknown tool ${name}`);
    }
  }
}

/* ---------------- prompt ---------------- */

async function systemPrompt(root: string): Promise<string> {
  const st = useCode.getState();
  const reuseTree = cachedTree && cachedTree.sessionId === st.sessionId && cachedTree.root === root;
  const [tree, mem] = await Promise.all([
    reuseTree
      ? Promise.resolve(cachedTree!.lines)
      : fsApi
          .tree(root, 300)
          .then((lines) => ((cachedTree = { sessionId: st.sessionId, root, lines }), lines))
          .catch(() => [] as string[]),
    projectMemory(root).catch(() => ({ text: "", files: [] as string[] })),
  ]);
  let s = `You are an expert software engineer working inside the user's project.
Project folder: ${root}

How to work:
- Look before you change: use list_files, find_files, search_code and read_file to understand the code first.
- Multi-step task? Start with update_plan (2-8 short steps). The moment a step is finished, tick it: update_plan done=[its number]. The user watches this list.
- Make small, targeted changes with edit_file / multi_edit (exact old_text, unique). Use create_file only for new files or full rewrites.
- Keep the existing code style. Don't touch unrelated code.
- You can see images: use view_image on reference pictures, mockups or screenshots in the project when they matter.
- In your earlier tool calls, file contents are replaced by "⟪omitted from memory …⟫" to save memory. That marker is NOT code: never copy it into a file — always write the real content.
- Your memory is small. Don't read big files again and again: use file_outline to recall what a file contains, and read only the lines you need (start_line/end_line).
- For big projects, write one file at a time and keep going until everything is written. Don't re-check finished files unless something is broken.
${
    st.mode === "agent"
      ? `- Verify before you say "done":
  1. check_project runs the type checker / linter / build. Fix every error it reports, then run it again.
  2. Web pages / UI: open them with browser_open and LOOK at the screenshot and console errors. Plain HTML: browser_open file://${root}/index.html. Apps with a dev server: start_server (e.g. "npm run dev"), then browser_open the URL it prints. Click and type with browser_click / browser_type to test the feature you built, like a user would.
  3. Logic: run the tests or a small script with run_command.
- Stop servers you started (stop_server) when you are finished, unless the user wants them running.
`
      : "- You cannot run commands in this mode. If something needs to run, tell the user the command. You can still look at plain HTML files with browser_open.\n"
  }${
    useStore.getState().settings.subagents.mode !== "off"
      ? "- Subagents are available (run_subagent), but use them ONLY when the user explicitly asks for a subagent or helper. Give each one a complete, self-contained task.\n"
      : ""
  }- When done, answer briefly: what you changed, and what you verified (and how). No long explanations unless asked.

Project files:
${tree.join("\n")}`;
  const ctx: string[] = [];
  for (const p of st.pinned) {
    try {
      const c = await fsApi.read(root, p);
      ctx.push(`<file path="${p}">\n${c.length > 30000 ? c.slice(0, 30000) + "\n…(truncated)" : c}\n</file>`);
    } catch {
      /* gone */
    }
  }
  if (ctx.length) s += `\n\nFiles the user pinned for you:\n${ctx.join("\n\n")}`;
  if (st.pcAccess) s += pcSystemPrompt() + "\nThe project tools (read_file, edit_file …) work inside the project; the pc_* tools work anywhere on the PC.";
  if (mem.text) s += `\n\nThe project's instructions for AI agents (follow them; they override your defaults):\n${mem.text}`;
  s += `\n\nAsking: when the request is ambiguous or a decision is really the user's (approach, library, look, scope), call ask_user with 2-4 options instead of guessing. Don't ask what you can find out from the code. Messages marked "sent while you were working" come from the user mid-task — follow them.`;
  if (st.mode === "plan")
    s += `\n\nPLAN MODE IS ON. You must NOT change anything: no edits, no commands. After the user approves your plan you get all agent tools — create_file, edit_file, multi_edit, run_command, check_project, start_server, browser_open, browser_screenshot, browser_click, browser_type, browser_eval, browser_console, git_commit — so plan with them (you start servers and check pages yourself; never plan to ask the user to run something). Research the code (read, search, outline, git, web), ask the user about real decisions with ask_user, then call exit_plan_mode with a clear markdown plan: goal, the files you will change and how, the steps, and how you will verify the result. Keep the plan concrete and short.`;
  return s;
}

/**
 * Memory marker for file contents of OLD tool calls. Local models imitate earlier calls, so the marker
 * must not look like content — and anything that still contains it is refused (see realText), never written.
 */
const omitted = (lines: number) => `⟪omitted from memory: ${lines} lines, already saved on disk — this is NOT file content⟫`;
// the second form is the marker of NiceAI 1.1.0 (still inside saved sessions)
const OMIT_LINE = /^\s*(⟪omitted[^⟫]*⟫|\[\d+ lines – already written to the file\])\s*$/;

/** File text from the model without memory markers. Throws when the model sent only the marker. */
export function realText(text: string, what: string): string {
  const lines = text.split("\n");
  if (!lines.some((l) => OMIT_LINE.test(l))) return text;
  const clean = lines.filter((l) => !OMIT_LINE.test(l)).join("\n");
  if (!clean.trim())
    throw new Error(
      `Your ${what} is only the memory marker "⟪omitted …⟫", not real code. NOTHING was written. ` +
        "Send the complete, real file content (write big files in parts: create_file for the first part, then edit_file to append the rest).",
    );
  return clean.replace(/^\n+/, "");
}

/** Old tool calls carry whole file contents (create_file/edit_file). The file is on disk now, so drop them. */
function shrinkOldToolArgs(api: ApiMsg[]) {
  const lastAssistant = api.map((m) => m.role).lastIndexOf("assistant");
  api.forEach((m, i) => {
    if (i >= lastAssistant || !m.tool_calls) return;
    for (const tc of m.tool_calls) {
      if (tc.function.arguments.length < 400) continue;
      try {
        const a = JSON.parse(tc.function.arguments);
        for (const k of ["content", "new_text", "old_text"]) if (typeof a[k] === "string" && a[k].length > 200) a[k] = omitted(a[k].split("\n").length);
        if (Array.isArray(a.edits))
          for (const e of a.edits as Record<string, unknown>[])
            for (const k of ["new_text", "old_text"]) if (typeof e[k] === "string" && (e[k] as string).length > 200) e[k] = omitted((e[k] as string).split("\n").length);
        tc.function.arguments = JSON.stringify(a);
      } catch {
        /* leave as is */
      }
    }
  });
}

function trimHistory(api: ApiMsg[], nCtx: number) {
  shrinkOldToolArgs(api);
  // rough budget: ~3.2 chars per token, keep 25% for the answer
  // last-resort safety net only: tidy (50%) and summarize (85%) normally keep the history smaller
  const budget = nCtx * 3.2 * 0.92;
  const contentSize = (c: unknown): number =>
    Array.isArray(c) ? c.reduce((a: number, p: { type?: string; text?: string }) => a + (p.type === "image_url" ? 3500 : (p.text ?? "").length), 0) : JSON.stringify(c ?? "").length;
  const size = () => api.reduce((a, m) => a + contentSize(m.content) + JSON.stringify(m.tool_calls ?? "").length + (m.reasoning_content?.length ?? 0), 0);
  // old thinking is the cheapest thing to forget (keep the newest)
  const withThought = api.map((m, i) => (m.reasoning_content ? i : -1)).filter((i) => i >= 0);
  for (const i of withThought.slice(0, -1)) {
    if (size() <= budget) break;
    delete api[i].reasoning_content;
  }
  // drop old pictures first (keep the 3 newest)
  const imgMsgs = api.map((m, i) => (Array.isArray(m.content) && m.content.some((p: { type?: string }) => p.type === "image_url") ? i : -1)).filter((i) => i >= 0);
  for (const i of imgMsgs.slice(0, Math.max(0, imgMsgs.length - 3))) {
    if (size() <= budget) break;
    api[i].content = (api[i].content as { type: string; text?: string }[]).map((p) => (p.type === "image_url" ? { type: "text", text: "[image removed to save memory]" } : p));
  }
  for (let i = 0; i < api.length && size() > budget; i++) {
    const m = api[i];
    if (m.role === "tool" && typeof m.content === "string" && m.content.length > 300) {
      m.content = m.content.slice(0, 200) + "\n…[old output removed to save memory]";
    }
  }
  for (let i = 0; i < api.length - 6 && size() > budget; i++) {
    const m = api[i];
    if (typeof m.content === "string" && m.content.length > 600) m.content = m.content.slice(0, 400) + "\n…[shortened]";
  }
}

/* ---------------- subagents ---------------- */

/** usage counter of the running task (subagent tokens count too) */
let currentUsage: ((t?: { prompt_n?: number; cache_n?: number; predicted_n?: number; predicted_ms?: number }) => void) | null = null;
let subDepth = 0;

/**
 * A helper agent with a fresh, separate memory. On this PC it uses the loaded model (one step at a
 * time, no extra VRAM); in "remote" mode it uses another PC's NiceAI / OpenAI-compatible API.
 * Only its short final report goes back into the main agent's memory.
 */
async function runSubagent(root: string, task: string, kind: "research" | "worker", cardId: string): Promise<string> {
  const app = useStore.getState();
  const cfg = app.settings.subagents;
  if (cfg.mode === "off") throw new Error("Subagents are turned off (Settings → Code).");
  const remote = cfg.mode === "remote";
  const base = remote ? cfg.url.trim().replace(/\/+$/, "").replace(/\/v1$/, "") : app.baseUrl("chat");
  if (!base) throw new Error(remote ? "No address set for the subagent PC (Settings → Code)." : "No model loaded.");
  if (!task.trim()) throw new Error("task is empty.");
  const where = remote ? new URL(base).host : "this PC";
  patchItem(cardId, { summary: `Subagent (${kind}, ${where}): ${task.slice(0, 90)}`, status: "running", output: "" });

  const hasBrowser = !!(await browserStatus().catch(() => null))?.binary;
  const [checkTool, findTool, multiEditTool] = WORKFLOW_TOOLS;
  const lookTools = BROWSER_TOOLS.filter((t) => ["browser_open", "browser_read", "browser_screenshot", "browser_console", "browser_eval"].includes(t.function.name));
  const tools = [
    ...READ_TOOLS,
    OUTLINE_TOOL,
    findTool,
    ...(hasBrowser ? (kind === "worker" ? BROWSER_TOOLS : lookTools) : []),
    ...WEB_TOOLS,
    ...(kind === "worker" ? [...EDIT_TOOLS, multiEditTool, ...(useCode.getState().mode === "agent" ? [RUN_TOOL, checkTool] : [])] : []),
  ];
  const tree = await fsApi.tree(root, 200).catch(() => [] as string[]);
  const sys = `You are a helper agent working for another AI agent in the user's project (${root}).
Do exactly this one task, then STOP and reply with a short report (at most ~250 words): what you found or changed, with file paths and line numbers. Nobody can answer questions, so make reasonable assumptions.
${kind === "research" ? "You may only read and look (files, browser, web). Do not try to change anything." : "You may edit files (the user reviews each change) and run checks. Keep changes small and verify them."}

Project files:
${tree.join("\n")}`;
  const api: ApiMsg[] = [{ role: "user", content: task }];
  const log: string[] = [];
  const note = (l: string) => {
    log.push(l);
    patchItem(cardId, { output: log.slice(-40).join("\n") });
  };
  subDepth++;
  try {
    for (let round = 0; round < 30; round++) {
      if (ctrl?.signal.aborted) throw new DOMException("aborted", "AbortError");
      const r = await streamCompletion(
        base,
        { model: "local", messages: [{ role: "system", content: sys }, ...api], tools, temperature: 0.6, top_p: 0.95, top_k: 20, chat_template_kwargs: { enable_thinking: false } },
        ctrl?.signal ?? new AbortController().signal,
        () => {},
        undefined,
        remote ? { key: cfg.key } : undefined,
      );
      currentUsage?.(r.timings);
      if (!r.toolCalls.length) {
        const report = r.content.trim() || "(the subagent returned no report)";
        patchItem(cardId, { status: "done", output: [...log, "", "Report:", report].join("\n") });
        return `Subagent report (${kind}, ${where}):\n${report.length > 4000 ? report.slice(0, 4000) + "…" : report}`;
      }
      api.push({ role: "assistant", content: r.content || null, tool_calls: r.toolCalls.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: t.arguments } })) });
      for (const tc of r.toolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = tc.arguments ? JSON.parse(tc.arguments) : {};
        } catch {
          api.push({ role: "tool", tool_call_id: tc.id, content: "Error: arguments were not valid JSON." });
          continue;
        }
        const tid = uid();
        pushItem({ kind: "tool", id: tid, name: tc.name, args, status: "running", summary: tc.name, sub: true });
        let result: string;
        try {
          if (!tools.some((t) => t.function.name === tc.name)) throw new Error(`${tc.name} is not available to this subagent.`);
          result = await execTool(root, tc.name, args, tid);
          const cur = useCode.getState().items.find((i) => i.id === tid);
          if (cur && cur.kind === "tool" && cur.status === "running") patchItem(tid, { status: "done" });
        } catch (e) {
          result = `Error: ${(e as Error).message ?? e}`;
          patchItem(tid, { status: "error", output: result });
        }
        const cur = useCode.getState().items.find((i) => i.id === tid);
        note(`${cur && cur.kind === "tool" ? cur.summary : tc.name}`);
        // remote helpers may have no vision: give them text only
        if (pendingImages.length && !remote) {
          api.push({ role: "tool", tool_call_id: tc.id, content: [{ type: "text", text: result }, ...pendingImages.map((i) => ({ type: "image_url", image_url: { url: i.url } }))] });
        } else {
          api.push({ role: "tool", tool_call_id: tc.id, content: result });
        }
        pendingImages = [];
      }
      trimHistory(api, 12000);
    }
    patchItem(cardId, { status: "error" });
    return "The subagent did not finish within 30 steps. Its last steps:\n" + log.slice(-10).join("\n");
  } finally {
    subDepth--;
  }
}

/* ---------------- auto-compaction ---------------- */

const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Compact the agent's memory when the last prompt filled more than this share of the context. */
const COMPACT_AT = 0.85;
/** Above this share, first tidy the history (no model call, nothing important lost). */
const TIDY_AT = 0.5;

/**
 * Lossless-ish clean-up in ONE go (so llama.cpp's prompt cache is invalidated once, not every step):
 * thinking of all but the last 2 steps, and old file reads / long outputs become one-line notes.
 * Returns the number of messages it shortened.
 */
function tidyHistory(api: ApiMsg[]): number {
  let n = 0;
  const assistants = api.map((m, i) => (m.role === "assistant" && m.reasoning_content ? i : -1)).filter((i) => i >= 0);
  for (const i of assistants.slice(0, -2)) {
    delete api[i].reasoning_content;
    n++;
  }
  // which tool produced each result
  const calls = new Map<string, { name: string; args: string }>();
  for (const m of api) for (const tc of m.tool_calls ?? []) calls.set(tc.id, { name: tc.function.name, args: tc.function.arguments });
  const toolIdx = api.map((m, i) => (m.role === "tool" ? i : -1)).filter((i) => i >= 0);
  for (const i of toolIdx.slice(0, -4)) {
    const m = api[i];
    if (typeof m.content !== "string" || m.content.length < 600) continue;
    const c = calls.get(m.tool_call_id ?? "");
    let a: Record<string, unknown> = {};
    try {
      a = JSON.parse(c?.args || "{}");
    } catch {
      /* keep empty */
    }
    if (c?.name === "read_file") {
      const lines = m.content.split("\n").filter((l) => /^ *\d+ {2}/.test(l));
      const first = lines[0]?.trim().split(/\s+/)[0] ?? "1";
      const last = lines[lines.length - 1]?.trim().split(/\s+/)[0] ?? "?";
      m.content = `[read earlier: ${a.path} lines ${first}–${last} — removed from memory; read_file it again if you need the exact text]`;
      readSince.delete(String(a.path));
    } else {
      m.content = m.content.slice(0, 300) + `\n…[rest of this ${c?.name ?? "tool"} output removed from memory]`;
    }
    n++;
  }
  return n;
}

/** Tokens to keep free for the next answer: the thinking budget plus room for the reply / file contents. */
function answerRoom(): number {
  const think = useCode.getState().thinking ? ({ low: 2048, medium: 4096, high: 12000 }[useStore.getState().settings.thinkDepth] ?? 4096) : 0;
  return think + 8192;
}

/** Rough prompt size of a history (images count ~1200 tokens, not their base64 size). */
function estimateTokens(api: ApiMsg[], sys: string): number {
  let chars = sys.length;
  for (const m of api) {
    const c = m.content;
    if (Array.isArray(c)) for (const p of c as { type?: string; text?: string }[]) chars += p.type === "image_url" ? 3800 : (p.text ?? "").length;
    else chars += typeof c === "string" ? c.length : 0;
    chars += JSON.stringify(m.tool_calls ?? "").length + (m.reasoning_content?.length ?? 0);
  }
  return Math.round(chars / 3.2);
}

/** Readable transcript of api messages for the summarizer (long parts cut). */
function transcript(msgs: ApiMsg[]): string {
  const cut = (t: string, n: number) => (t.length > n ? t.slice(0, n) + ` …(+${t.length - n} chars)` : t);
  const text = (c: unknown) =>
    typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { type?: string; text?: string }) => (p.type === "image_url" ? "[image]" : p.text ?? "")).join(" ") : "";
  return msgs
    .map((m) => {
      if (m.role === "tool") return `TOOL RESULT: ${cut(text(m.content), 700)}`;
      const calls = (m.tool_calls ?? []).map((tc) => `→ ${tc.function.name}(${cut(tc.function.arguments, 260)})`).join("\n");
      return `${m.role.toUpperCase()}: ${cut(text(m.content), m.role === "user" ? 2500 : 1200)}${calls ? "\n" + calls : ""}`;
    })
    .join("\n\n");
}

/**
 * Replace everything before the current step with a short model-written summary, so long agent runs
 * stay fast and never hit the context limit. Returns the new history, or null when it can't help.
 */
async function compactHistory(base: string, api: ApiMsg[], taskIdx: number, signal: AbortSignal, itemId: string): Promise<ApiMsg[] | null> {
  // keep the current step whole: the last assistant message with tool calls + its tool results
  let tail = api.length;
  for (let i = api.length - 1; i > taskIdx; i--) {
    if (api[i].role === "assistant") {
      tail = i;
      break;
    }
  }
  const older = api.slice(0, tail);
  if (older.length < 4) return null;
  const task = api[taskIdx];
  const taskText = typeof task?.content === "string" ? task.content : transcript([task]).replace(/^USER: /, "");
  const plan = useCode.getState().plan;
  const changed = [...new Set(useCode.getState().items.flatMap((i) => (i.kind === "tool" && i.diff && i.status === "accepted" ? [i.diff.path] : [])))];
  const r = await streamCompletion(
    base,
    {
      model: "local",
      messages: [
        {
          role: "system",
          content:
            "You compress the working memory of an AI coding agent so it can continue its task with a short context. " +
            "Write at most 350 words in these sections: GOAL (what the user wants), DONE (what exists now: files with their purpose, features finished, checks that passed), " +
            "FACTS (names, APIs, ports, commands, decisions the agent must remember), PROBLEMS (open errors or bugs), NEXT (only work that is NOT done yet — never list a file that already exists as something to create). " +
            "Be specific (file paths, function names). No code blocks. Do not invent anything.",
        },
        {
          role: "user",
          content: `TASK:\n${taskText.slice(0, 3000)}\n\n${plan.length ? `PLAN:\n${plan.map((p, i) => `${p.done ? "[x]" : "[ ]"} ${i + 1}. ${p.text}`).join("\n")}\n\n` : ""}${changed.length ? `FILES CHANGED SO FAR: ${changed.join(", ")}\n\n` : ""}HISTORY:\n${transcript(older.slice(Math.max(0, taskIdx > 0 ? 0 : 1)))}`.slice(0, 60000),
        },
      ],
      temperature: 0.3,
      max_tokens: 900,
      chat_template_kwargs: { enable_thinking: false },
    },
    signal,
    () => {},
  );
  const summary = r.content.trim();
  if (summary.length < 80) return null;
  // facts from disk, not from memory: every file this session wrote, with its real size
  const root = useCode.getState().root!;
  const onDisk: string[] = [];
  for (const f of changed.slice(0, 60)) {
    const t = await fsApi.read(root, f).catch(() => null);
    if (t !== null) onDisk.push(`- ${f} (${t.split("\n").length} lines)`);
  }
  readSince.clear();
  patchItem(itemId, { output: summary + (onDisk.length ? `\n\nFILES ON DISK:\n${onDisk.join("\n")}` : "") });
  return [
    {
      role: "user",
      content:
        `${taskText}\n\n[Progress so far — your earlier steps were compacted into this summary to save memory.]\n${summary}` +
        (onDisk.length
          ? `\n\nFILES THAT ALREADY EXIST (written in this session, complete and saved — do NOT recreate them; to change one, read_file it and use edit_file):\n${onDisk.join("\n")}`
          : "") +
        "\n\nContinue with the NEXT steps only. Never redo work listed as done.",
    },
    ...api.slice(tail),
  ];
}

const VERIFY_NUDGE = (browser: boolean) =>
  "Before you finish: you changed files but did not check them yet. Verify your work now: " +
  "run check_project (type check / lint / build)" +
  (browser ? "; if you changed anything visible in a web page, open it with browser_open (start_server first if it needs a dev server), look at the screenshot and the console errors" : "") +
  ". Fix whatever fails and check again. Then finish with a short summary that says what you verified. If checking is impossible, say why in one sentence.";

/** Hand messages the user typed while the agent worked to the model (as user messages) and show them. */
function deliverQueue(api: ApiMsg[]) {
  const q = useCode.getState().queue;
  if (!q.length) return;
  useCode.setState({ queue: [] });
  for (const text of q) {
    pushItem({ kind: "user", id: uid(), text, queued: true });
    api.push({ role: "user", content: `[The user sent this while you were working — take it into account now]\n${text}` });
  }
}

/** Queue a message for the running agent. */
export function queueMessage(text: string) {
  const t = text.trim();
  if (t) useCode.setState((s) => ({ queue: [...s.queue, t] }));
}

/* ---------------- agent loop ---------------- */

let ctrl: AbortController | null = null;

export function stopAgent() {
  ctrl?.abort();
  for (const [id, r] of waiting) {
    r({ ok: false });
    waiting.delete(id);
  }
}

export async function runAgent(userText: string, contextNote?: string[], images: string[] = []) {
  const st = useCode.getState();
  const app = useStore.getState();
  if (!st.root) return;
  if (st.running) return;
  let base = app.baseUrl("chat");
  if (!base) {
    // If a model is currently loading or can be switched back automatically, show live feedback immediately!
    const chatEng = app.engines.chat;
    const canWait = chatEng?.status === "loading" || !!app.settings.defaultModel || (app.engines.image && app.engines.image.status !== "off");
    if (!canWait) {
      app.toast(app.settings.lang === "de" ? "Lade zuerst ein Modell (oben rechts)." : "Load a model first (top right).", "error");
      return;
    }
    useCode.setState({ running: true });
    setActivity("loading", undefined, app.settings.lang === "de" ? "Modell wird geladen…" : "Loading model…");
    try {
      if (chatEng?.status === "loading") {
        // Wait for the in-progress model load to finish instead of failing silently
        const tWait = Date.now();
        while (useStore.getState().engines.chat?.status === "loading" && Date.now() - tWait < 300_000) {
          await new Promise((r) => setTimeout(r, 300));
        }
      } else {
        await backToChat();
      }
      base = useStore.getState().baseUrl("chat");
    } finally {
      if (!base) useCode.setState({ running: false, activity: null });
    }
    if (!base) {
      app.toast(app.settings.lang === "de" ? "Lade zuerst ein Modell (oben rechts)." : "Load a model first (top right).", "error");
      return;
    }
  }
  const root = st.root;

  // context: active file + selection
  let content = userText;
  const ctxLabels: string[] = [...(contextNote ?? [])];
  const sel = st.selection;
  const activeTab = st.tabs.find((t) => t.path === st.active && t.kind === "file");
  if (activeTab && !contextNote?.length) {
    ctxLabels.push(activeTab.path);
    content = `(I currently have ${activeTab.path} open in the editor.)\n\n${content}`;
    if (sel && sel.path === activeTab.path && sel.text.trim()) {
      const startLine = activeTab.content.slice(0, sel.from).split("\n").length;
      ctxLabels.push(`selection L${startLine}`);
      content += `\n\nSelected code in ${sel.path} (from line ${startLine}):\n\`\`\`\n${sel.text}\n\`\`\``;
    }
  }

  const userId = uid();
  pushItem({ kind: "user", id: userId, text: userText, context: ctxLabels, images: images.length ? images : undefined, apiIndex: st.api.length });
  turnId = userId;
  const userContent = images.length ? [...images.map((url) => ({ type: "image_url", image_url: { url } })), { type: "text", text: content }] : content;
  const api: ApiMsg[] = [...st.api, { role: "user", content: userContent }];
  pendingImages = [];
  const price = useStore.getState().settings.apiPrice;
  const stats: TaskStats = { inTok: 0, cachedTok: 0, outTok: 0, genMs: 0, steps: 0, ms: 0, cost: 0, priceLabel: price.label, lastIn: 0 };
  const taskStart = performance.now();
  const addUsage = (t?: { prompt_n?: number; cache_n?: number; predicted_n?: number; predicted_ms?: number }) => {
    if (!t) return;
    const cached = t.cache_n ?? 0;
    stats.inTok += (t.prompt_n ?? 0) + cached;
    if (subDepth === 0) stats.lastIn = (t.prompt_n ?? 0) + cached + (t.predicted_n ?? 0);
    stats.cachedTok += cached;
    stats.outTok += t.predicted_n ?? 0;
    stats.genMs += t.predicted_ms ?? 0;
    stats.steps++;
    stats.ms = performance.now() - taskStart;
    const cachedPrice = price.cachedPerM ?? price.inPerM;
    stats.cost = ((stats.inTok - stats.cachedTok) * price.inPerM + stats.cachedTok * cachedPrice + stats.outTok * price.outPerM) / 1e6;
    useCode.setState({ taskStats: { ...stats } });
  };
  useCode.setState({ running: true, api, plan: [], taskStats: { ...stats } });
  setActivity("loading");
  currentUsage = addUsage;
  ctrl = new AbortController();

  if (cachedBrowserBinary === null) {
    cachedBrowserBinary = !!(await browserStatus().catch(() => null))?.binary;
  }
  const hasBrowser = cachedBrowserBinary;
  const [checkTool, findTool, multiEditTool, planTool] = WORKFLOW_TOOLS;
  const lookTools = BROWSER_TOOLS.filter((t) => ["browser_open", "browser_read", "browser_screenshot", "browser_console"].includes(t.function.name));
  /** Tools for the current mode: plan = read-only research + questions + exit_plan_mode; ask = no commands; agent = everything. */
  const toolsFor = (mode: string) => {
    const s2 = useCode.getState();
    const read = [...READ_TOOLS, OUTLINE_TOOL, findTool, ...(app.engines.chat?.vision ? [IMAGE_TOOL] : []), ASK_TOOL, ...WEB_TOOLS, GIT_TOOLS[0], GIT_TOOLS[1]];
    if (mode === "plan") return [...read, ...(hasBrowser ? lookTools : []), EXIT_PLAN_TOOL];
    return [
      ...(s2.pcAccess ? PC_TOOLS : []),
      ...read,
      planTool,
      ...EDIT_TOOLS,
      multiEditTool,
      ...(mode === "agent" ? [RUN_TOOL, checkTool, ...SERVER_TOOLS, GIT_TOOLS[2]] : []),
      ...(hasBrowser ? (mode === "agent" ? BROWSER_TOOLS : lookTools) : []),
      ...(app.settings.subagents.mode !== "off" ? [SUBAGENT_TOOL] : []),
    ];
  };
  const nCtx = app.engines.chat?.nCtx ?? 16384;

  let noThinkNext = false;
  const repeatCount = new Map<string, number>();
  try {
    let sysMode = useCode.getState().mode;
    let sys = await systemPrompt(root);
    // self-check: after changing files the agent must verify before it may finish (once per task)
    let edited = false;
    let verified = false;
    let nudged = false;
    // plan upkeep: remind the model to tick finished steps (it tends to forget)
    let sinceTick = 0;
    let planNudged = false;
    let taskIdx = st.api.length;
    /** Summarize older steps; returns false when it could not free memory. */
    const compactNow2 = async (before: number): Promise<boolean> => {
      setActivity("compacting");
      const tid = uid();
      pushItem({ kind: "tool", id: tid, name: "compact", args: {}, status: "running", summary: `Memory ${Math.round((before / nCtx) * 100)}% full — summarizing earlier steps…` });
      try {
        const next = await compactHistory(base!, api, taskIdx, ctrl!.signal, tid);
        if (next) {
          api.splice(0, api.length, ...next);
          taskIdx = 0;
          const est = estimateTokens(api, sys);
          stats.lastIn = est;
          useCode.setState({ taskStats: { ...stats }, api: [...api] });
          patchItem(tid, { status: "done", summary: `Compacted memory: ${fmtK(before)} → ~${fmtK(est)} tokens` });
          return est < before * 0.8;
        }
        patchItem(tid, { status: "done", summary: "Memory is full, but there was nothing older to compact" });
      } catch (e) {
        if ((e as Error).name === "AbortError") throw e;
        patchItem(tid, { status: "error", summary: "Could not compact memory — shortening old steps instead", output: String(e) });
      }
      stats.lastIn = 0;
      return false;
    };
    let lengthRetried = false;
    let tidiedTo = 0;
    for (let round = 0; round < 100; round++) {
      // plan approved mid-task → agent mode: new instructions and tools
      if (useCode.getState().mode !== sysMode) {
        sysMode = useCode.getState().mode;
        sys = await systemPrompt(root);
      }
      const tools = toolsFor(sysMode);
      // messages the user typed while the agent was working
      deliverQueue(api);
      // long run? compact older steps into a summary before the memory gets slow or full
      // compact before the memory gets too full for the next answer (thinking + reply + file contents)
      const used = stats.lastIn || estimateTokens(api, sys);
      // tidy only after the history grew by 15% of the context since the last tidy-up (keeps the prompt cache warm)
      if ((round > 0 || taskIdx > 0) && used > nCtx * TIDY_AT && used > tidiedTo + nCtx * 0.15 && used < nCtx * COMPACT_AT && used + answerRoom() <= nCtx) {
        const n = tidyHistory(api);
        const est = estimateTokens(api, sys);
        tidiedTo = n ? est : used;
        if (n) {
          stats.lastIn = est;
          pushItem({ kind: "tool", id: uid(), name: "compact", args: {}, status: "done", summary: `Tidied memory: ${fmtK(used)} → ~${fmtK(est)} tokens (old thinking and file reads)` });
        }
      }
      const used2 = stats.lastIn || estimateTokens(api, sys);
      if ((round > 0 || taskIdx > 0) && (used2 > nCtx * COMPACT_AT || used2 + answerRoom() > nCtx)) await compactNow2(used2);
      trimHistory(api, nCtx - Math.round(sys.length / 3.2));
      const aid = uid();
      setActivity("loading");
      pushItem({ kind: "assistant", id: aid, text: "", reasoning: "", streaming: true });
      let last = 0;
      let lastTool = 0;
      const t0 = performance.now();
      let thinkEnd = 0;
      // each round gets its own abort so a detected loop can stop just this attempt
      const roundCtrl = new AbortController();
      const onStop = () => roundCtrl.abort();
      ctrl.signal.addEventListener("abort", onStop);
      let looped = false;
      let r: Awaited<ReturnType<typeof streamCompletion>>;
      let lastText = "";
      let lastReasoning = "";
      try {
        r = await streamCompletion(
          base,
          {
            model: "local",
            messages: [{ role: "system", content: sys }, ...api],
            tools,
            temperature: 0.6,
            top_p: 0.95,
            top_k: 20,
            min_p: 0,
            presence_penalty: 0,
            chat_template_kwargs: thinkingKwargs(
              useCode.getState().thinking && !noThinkNext,
              useStore.getState().settings.thinkDepth,
            ),
          },
          roundCtrl.signal,
          (c, rs) => {
            const firstToken = !lastText && !lastReasoning;
            lastText = c;
            lastReasoning = rs;
            if (c && !thinkEnd) thinkEnd = performance.now();
            if (c) setActivity("writing");
            else if (rs) setActivity("thinking");
            const now = performance.now();
            if (!firstToken && now - last < 90) return;
            last = now;
            if (!looped && (isLooping(rs) || isLooping(c, 5))) {
              looped = true;
              roundCtrl.abort();
            }
            useCode.setState((s) => ({ items: s.items.map((i) => (i.id === aid ? { ...i, text: c, reasoning: rs } : i)) as Item[] }));
          },
          (calls) => {
            if (!thinkEnd) thinkEnd = performance.now();
            const c = calls[calls.length - 1];
            if (!c) return;
            const path = c.arguments.match(/"path"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1];
            setActivity(toolActivityKind(c.name), path);
            const now = performance.now();
            if (lastTool > 0 && now - lastTool < 120) return;
            lastTool = now;
            const writing = { name: c.name, path, chars: c.arguments.length, lines: (c.arguments.match(/\\n/g) ?? []).length };
            useCode.setState((s) => ({ items: s.items.map((i) => (i.id === aid ? { ...i, writing } : i)) as Item[] }));
          },
        );
      } catch (e) {
        ctrl.signal.removeEventListener("abort", onStop);
        if (looped && !ctrl.signal.aborted) {
          // stuck in a loop: keep what it thought, then retry this step once without thinking
          const de = useStore.getState().settings.lang === "de";
          patchItem(aid, {
            text: lastText,
            reasoning: lastReasoning,
            streaming: false,
            writing: undefined,
            error: de
              ? "Das Modell hing in einer Gedankenschleife fest – ich mache ohne Nachdenken weiter."
              : "The model got stuck in a thinking loop – continuing without thinking.",
          } as Partial<Item>);
          if (noThinkNext) throw new Error(de ? "Das Modell wiederholt sich auch ohne Nachdenken. Formuliere die Aufgabe kleiner." : "The model keeps repeating itself even without thinking. Try a smaller task.");
          noThinkNext = true;
          round--;
          continue;
        }
        throw e;
      }
      ctrl.signal.removeEventListener("abort", onStop);
      noThinkNext = false;
      addUsage(r.timings);
      patchItem(aid, {
        text: r.content,
        reasoning: r.reasoning,
        streaming: false,
        writing: undefined,
        tps: r.timings?.predicted_per_second,
        thinkMs: r.reasoning ? (thinkEnd || performance.now()) - t0 : undefined,
      } as Partial<Item>);
      if (r.timings?.predicted_per_second) app.setTps(r.timings.predicted_per_second);
      if (!r.content && !r.reasoning) useCode.setState((s) => ({ items: s.items.filter((i) => i.id !== aid) }));
      if (r.finish === "length") {
        // the answer ran out of room: drop the cut-off attempt, summarize, and redo this step once
        if (!lengthRetried && (await compactNow2(stats.lastIn || estimateTokens(api, sys) + (r.timings?.predicted_n ?? 0)))) {
          lengthRetried = true;
          useCode.setState((s) => ({ items: s.items.filter((i) => i.id !== aid) }));
          round--;
          continue;
        }
        pushItem({ kind: "assistant", id: uid(), text: "", reasoning: "", error: memoryFullMsg("code") });
        break;
      }
      lengthRetried = false;
      if (!r.toolCalls.length) {
        api.push({ role: "assistant", content: r.content });
        if (useCode.getState().queue.length) continue; // the user wrote something meanwhile: answer that too
        const open = useCode.getState().plan.map((x, i) => (x.done ? 0 : i + 1)).filter(Boolean);
        if (open.length && !planNudged) {
          planNudged = true;
          const tid = uid();
          pushItem({ kind: "tool", id: tid, name: "self_check", args: {}, status: "done", summary: "Asked the AI to update its plan before finishing" });
          api.push({
            role: "user",
            content: `Before you finish: your plan still has unchecked steps (${open.join(", ")}). Tick every step you actually finished with update_plan done=[…]. For steps you did not do, say so in your summary (or do them now).`,
          });
          continue;
        }
        if (useCode.getState().mode === "agent" && edited && !verified && !nudged) {
          nudged = true;
          const tid = uid();
          pushItem({ kind: "tool", id: tid, name: "self_check", args: {}, status: "done", summary: "Asked the AI to check its work before finishing" });
          api.push({ role: "user", content: VERIFY_NUDGE(hasBrowser) });
          continue;
        }
        break;
      }
      api.push({
        role: "assistant",
        content: r.content || null,
        // the template shows this thinking again in the next step of the same task → no re-planning from scratch
        reasoning_content: r.reasoning || undefined,
        tool_calls: r.toolCalls.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: t.arguments } })),
      });
      for (const tc of r.toolCalls) {
        let args: Record<string, unknown> = {};
        try {
          args = tc.arguments ? JSON.parse(tc.arguments) : {};
        } catch {
          api.push({ role: "tool", tool_call_id: tc.id, content: "Error: arguments were not valid JSON. Try again." });
          continue;
        }
        const tid = uid();
        setActivity(toolActivityKind(tc.name), typeof args.path === "string" ? args.path : typeof args.command === "string" ? args.command.slice(0, 60) : undefined);
        pushItem({ kind: "tool", id: tid, name: tc.name, args, status: "running", summary: tc.name });
        let result: string;
        // action-loop guard: the same read/search 3x in one task means the agent is going in circles
        const key = tc.name + ":" + JSON.stringify(tc.name === "read_file" ? { p: args.path, s: Math.floor((Number(args.start_line) || 1) / 50) } : args);
        const seen = (repeatCount.get(key) ?? 0) + 1;
        repeatCount.set(key, seen);
        const isRead = ["read_file", "list_files", "search_code", "file_outline", "view_image", "git_diff"].includes(tc.name);
        if (isRead && seen >= 3) {
          result =
            `STOP: you already did ${tc.name} ${JSON.stringify(args)} ${seen - 1} times in this task. ` +
            "Its output was removed from your memory to save space, so reading it again will not help. Do NOT repeat it. " +
            "Use file_outline if you only need names, otherwise continue with the next step: write the next missing file or finish.";
          patchItem(tid, { status: "error", summary: `Skipped repeated ${tc.name} (${seen}×)`, output: result });
          api.push({ role: "tool", tool_call_id: tc.id, content: result });
          continue;
        }
        try {
          result = await execTool(root, tc.name, args, tid);
          if (["edit_file", "create_file", "multi_edit"].includes(tc.name) && /successfully/.test(result)) {
            edited = true;
            verified = false;
          }
          if (["check_project", "run_command", "browser_open", "browser_screenshot", "start_server"].includes(tc.name)) verified = true;
          if (tc.name === "update_plan") sinceTick = 0;
          else if (subDepth === 0 && !/^Error/.test(result)) {
            sinceTick++;
            const plan = useCode.getState().plan;
            const next = plan.findIndex((x) => !x.done);
            const milestone = ["edit_file", "create_file", "multi_edit", "check_project", "run_command", "browser_open", "start_server", "run_subagent"].includes(tc.name);
            if (next >= 0 && milestone && sinceTick >= 2) {
              result += `\n\n[Plan ${plan.filter((x) => x.done).length}/${plan.length}] Current step ${next + 1}: "${plan[next].text}". If it (or an earlier step) is finished now, tick it with update_plan done=[${next + 1}].`;
              sinceTick = 0;
            }
          }
          const cur = useCode.getState().items.find((i) => i.id === tid);
          if (cur && cur.kind === "tool" && cur.status === "running") patchItem(tid, { status: "done" });
        } catch (e) {
          result = `Error: ${(e as Error).message ?? e}`;
          patchItem(tid, { status: "error", output: result });
        }
        if (pendingImages.length) {
          // the picture goes INTO the tool result: a separate user message would make the model forget its plan
          api.push({ role: "tool", tool_call_id: tc.id, content: [{ type: "text", text: result }, ...pendingImages.map((i) => ({ type: "image_url", image_url: { url: i.url } }))] });
          pendingImages = [];
        } else {
          api.push({ role: "tool", tool_call_id: tc.id, content: result });
        }
        if (ctrl.signal.aborted) throw new DOMException("aborted", "AbortError");
      }
      useCode.setState({ api: [...api] });
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") {
      pushItem({ kind: "assistant", id: uid(), text: "", reasoning: "", error: friendlyError(e) });
    }
  } finally {
    turnId = null;
    const last = [...useCode.getState().items].reverse().find((i) => i.kind === "assistant" && (i.text || i.error)) as Extract<Item, { kind: "assistant" }> | undefined;
    notify(last?.error ? "NiceAI stopped" : "NiceAI is done", (last?.error ?? last?.text ?? "").replace(/[#*`_>]/g, "").trim().split("\n")[0] ?? "");
    currentUsage = null;
    stats.ms = performance.now() - taskStart;
    if (stats.steps) pushItem({ kind: "stats", id: uid(), stats: { ...stats } });
    useCode.setState((s) => ({ running: false, activity: null, api: [...api], items: s.items.map((i) => (i.kind === "assistant" && i.streaming ? { ...i, streaming: false } : i)) }));
    ctrl = null;
    persistSession();
  }
}

/* ---------------- quick actions ---------------- */

export type QuickAction = "explain" | "fix" | "comment" | "tests" | "optimize";

export function quickAction(a: QuickAction) {
  const st = useCode.getState();
  const sel = st.selection;
  const tab = st.tabs.find((t) => t.path === st.active && t.kind === "file");
  if (!tab) return;
  const text = sel && sel.path === tab.path && sel.text.trim() ? sel.text : tab.content;
  const startLine = sel && sel.path === tab.path && sel.text.trim() ? tab.content.slice(0, sel.from).split("\n").length : 1;
  const endLine = startLine + text.split("\n").length - 1;
  const where = `${tab.path} (lines ${startLine}–${endLine})`;
  const code = `\`\`\`\n${text.length > 24000 ? text.slice(0, 24000) + "\n…" : text}\n\`\`\``;
  const prompts: Record<QuickAction, string> = {
    explain: `Explain what this code in ${where} does, step by step, in simple words:\n${code}`,
    fix: `Find bugs in this code from ${where} and fix them with edit_file. Say briefly what was wrong.\n${code}`,
    comment: `Add clear, useful comments/docstrings to this code in ${where} with edit_file. Do not change behavior.\n${code}`,
    tests: `Write tests for this code from ${where}. Put them where this project keeps tests (use create_file)${st.mode === "agent" ? ", then run them and fix failures" : ""}.\n${code}`,
    optimize: `Make this code from ${where} faster and cleaner without changing what it does. Apply it with edit_file and explain the gains briefly.\n${code}`,
  };
  const labels: Record<QuickAction, string> = { explain: "Explain", fix: "Fix", comment: "Add comments", tests: "Write tests", optimize: "Optimize" };
  // show a short user line, send the full prompt
  runAgentWithDisplay(prompts[a], `${labels[a]}: ${where}`);
}

async function runAgentWithDisplay(prompt: string, display: string, context: string[] = ["quick action"], images: string[] = []) {
  // runAgent shows the user text; we want a short label instead of the whole code block
  const before = useCode.getState().items.length;
  const p = runAgent(prompt, context, images);
  // replace the displayed text of the user item that runAgent just added
  setTimeout(() => {
    const items = useCode.getState().items;
    const it = items[before];
    if (it && it.kind === "user") patchItem(it.id, { text: display } as Partial<Item>);
  }, 0);
  await p;
}

/* ---------------- one-click workflows ---------------- */

export interface Workflow {
  id: string;
  label: string;
  prompt: string;
  custom?: boolean;
}

export const BUILTIN_WORKFLOWS: Workflow[] = [
  {
    id: "fix-errors",
    label: "Fix all errors",
    prompt:
      "Run check_project. Fix every error it reports (type errors, lint errors, build failures), then run check_project again. Repeat until it is clean. Finish with a short list of what was wrong.",
  },
  {
    id: "browser-check",
    label: "Check in browser",
    prompt:
      "Test this project in the browser like a real user. If it has a dev server script, start it with start_server; otherwise open its index.html with browser_open. Look at the screenshot and the console errors, then click through the main features with browser_click / browser_type. Also check a phone-sized screen (width 390). Fix every bug or visual problem you find and check again. Stop the server at the end and summarize what you tested and fixed.",
  },
  {
    id: "tests",
    label: "Write & run tests",
    prompt:
      "Find the most important logic in this project that has no tests. Write focused tests where this project keeps its tests, using its existing test framework (if there is none, use the standard one for the language). Run them (check_project with tests=true, or run_command) and fix failures — in the tests, or real bugs in the code. Summarize what is now covered and which bugs you found.",
  },
  {
    id: "review",
    label: "Review my changes",
    prompt:
      "Review my uncommitted changes (use git_diff). Look for bugs, missed edge cases, leftover debug code, security problems and style issues. Do NOT edit any files. Run check_project to confirm the build is clean. Then list concrete findings with file:line, most important first, each with a suggested fix.",
  },
  {
    id: "tour",
    label: "Explain this project",
    prompt:
      "Give me a short tour of this project: what it does, how it is structured (main folders and the most important files), how to run it, and where I would start to change things. Read only what you need; keep it under 300 words.",
  },
];

const WF_KEY = "niceai-workflows";
export function loadWorkflows(): Workflow[] {
  try {
    const custom = JSON.parse(localStorage.getItem(WF_KEY) ?? "[]") as Workflow[];
    return [...BUILTIN_WORKFLOWS, ...custom.filter((w) => w.label && w.prompt).map((w) => ({ ...w, custom: true }))];
  } catch {
    return BUILTIN_WORKFLOWS;
  }
}
export function saveCustomWorkflow(label: string, prompt: string) {
  const all = loadWorkflows().filter((w) => w.custom);
  all.push({ id: uid(), label: label.trim().slice(0, 40), prompt: prompt.trim(), custom: true });
  localStorage.setItem(WF_KEY, JSON.stringify(all.map(({ id, label, prompt }) => ({ id, label, prompt }))));
}
export function deleteCustomWorkflow(id: string) {
  const all = loadWorkflows().filter((w) => w.custom && w.id !== id);
  localStorage.setItem(WF_KEY, JSON.stringify(all.map(({ id, label, prompt }) => ({ id, label, prompt }))));
}
export function runWorkflow(w: Workflow) {
  return runAgentWithDisplay(w.prompt, w.label);
}

/** URL each background server printed (for the session panel). */
export const serverUrl = (name: string) => servers.get(name)?.url;

/** Stop everything the agent started in the background (servers, browser). */
export async function stopBackground() {
  for (const name of servers.keys()) await invoke("proc_stop", { name }).catch(() => {});
  servers.clear();
  await browserClose().catch(() => {});
}

/* ---------------- what you type: commands, notes, @files ---------------- */

const note = (summary: string, output?: string) => pushItem({ kind: "tool", id: uid(), name: "note", args: {}, status: "done", summary, output });

const HELP = `**Commands** — type \`/\` in the box
${BUILTIN_COMMANDS.map((c) => `- \`/${c.name}\` — ${c.description}`).join("\n")}
- your own: put \`name.md\` files in \`.niceai/commands/\` → \`/name\` (\`$ARGUMENTS\` = what you type after it)

**Prefixes**
- \`# text\` — save a note to the project memory (${MEMORY_FILE})
- \`@path/file\` — attach a file to your message (autocomplete after @)

**Keys**
- **Enter** send · **Shift+Enter** new line · **↑ / ↓** earlier prompts
- **Esc** stop the agent · **Shift+Tab** switch Ask / Plan / Agent
- **Alt+Y / Alt+N** accept / reject · **Alt+1-4** answer a question

**While it works** you can keep typing: your message is delivered at its next step.`;

/**
 * Everything typed into the Code box goes through here: /commands, "# note", @file mentions,
 * messages for a running agent, then the agent itself.
 */
export async function runInput(raw: string, images: string[] = []): Promise<void> {
  const st = useCode.getState();
  const root = st.root;
  const text = raw.trim();
  if (!root || (!text && !images.length)) return;
  if (st.running) {
    queueMessage(text);
    return;
  }
  rememberPrompt(root, text);

  // "# always use pnpm" → project memory
  if (/^#(?!#)\s*\S/.test(text)) {
    await addMemoryNote(root, text.replace(/^#\s*/, ""));
    note(`Saved to project memory (${MEMORY_FILE})`, text.replace(/^#\s*/, ""));
    projectMemory(root).then((m) => useCode.setState({ memoryFiles: m.files }));
    useCode.setState({ treeTick: Date.now() });
    return;
  }

  if (text.startsWith("/")) {
    const cmd = text.slice(1).split(/\s+/)[0].toLowerCase();
    const args = text.slice(1 + cmd.length).trim();
    const wf = (id: string) => BUILTIN_WORKFLOWS.find((w) => w.id === id)!.prompt + (args ? `\n\nFocus: ${args}` : "");
    switch (cmd) {
      case "help":
        pushItem({ kind: "assistant", id: uid(), text: HELP, reasoning: "" });
        return;
      case "clear":
        newSession();
        return;
      case "plan":
        useCode.setState({ mode: "plan" });
        saveCodePrefs({ mode: "plan" });
        if (args) await runAgentWithDisplay(args, text, []);
        else note("Plan mode on — the agent researches and proposes a plan before changing anything");
        return;
      case "init":
        return runAgentWithDisplay(
          `Explore this project and write ${MEMORY_FILE} at the project root: the instructions an AI coding agent needs here. Sections: what the project is (2-3 lines); how to install, run, build, test and lint (exact commands, verified from package.json / Makefile / README etc.); the folder structure with the most important files; code style and conventions you observe; gotchas. Under 80 lines, concrete, no filler. If ${MEMORY_FILE} already exists, improve it instead.${args ? `\n\nAlso: ${args}` : ""}`,
          text,
          [],
        );
      case "review":
        return runAgentWithDisplay(wf("review"), text, []);
      case "fix":
        return runAgentWithDisplay(wf("fix-errors"), text, []);
      case "test":
        return runAgentWithDisplay(wf("tests"), text, []);
      case "commit":
        return runAgentWithDisplay(
          `Commit my changes: look at git_status and git_diff, then call git_commit with a clear message (summary ≤ 72 characters in the imperative, then a short body if useful). Group unrelated changes into separate commits.${args ? `\n\n${args}` : ""}`,
          text,
          [],
        );
      case "compact":
        await compactNow();
        return;
      case "undo": {
        const last = [...st.items].reverse().find((i) => i.kind === "user" && i.checkpoint && Object.keys(i.checkpoint).length);
        if (!last) note("Nothing to undo — no file changes in this session");
        else await rewind(last.id, false);
        return;
      }
      case "memory": {
        if (!(await fsApi.exists(root, MEMORY_FILE))) await fsApi.write(root, MEMORY_FILE, `# ${root.split("/").pop()}\n\nInstructions for AI coding agents working in this project.\n`);
        window.dispatchEvent(new Event("niceai-open-editor"));
        openFile(MEMORY_FILE);
        useCode.setState({ treeTick: Date.now() });
        return;
      }
      case "cost": {
        const all = st.items.filter((i): i is Extract<Item, { kind: "stats" }> => i.kind === "stats").map((i) => i.stats);
        if (!all.length) return note("No tasks yet in this session");
        const sum = all.reduce((a, b) => ({ ...a, inTok: a.inTok + b.inTok, cachedTok: a.cachedTok + b.cachedTok, outTok: a.outTok + b.outTok, genMs: a.genMs + b.genMs, steps: a.steps + b.steps, ms: a.ms + b.ms, cost: a.cost + b.cost }));
        pushItem({ kind: "stats", id: uid(), stats: sum });
        return;
      }
      case "export":
        window.dispatchEvent(new Event("niceai-export-session"));
        return;
      default: {
        const custom = await customCommandText(root, cmd, args).catch(() => null);
        if (custom) return runAgentWithDisplay(custom, text, []);
        useStore.getState().toast(`Unknown command /${cmd} — type /help`, "error");
        return;
      }
    }
  }

  // @file mentions: attach those files (only scan disk when '@' is actually present!)
  if (text.includes("@")) {
    const files = new Set(await fsApi.tree(root, 20000).catch(() => [] as string[]));
    const paths = mentionedPaths(text, files);
    if (paths.length) {
      const blocks: string[] = [];
      for (const p of paths.slice(0, 8)) {
        const c = await fsApi.read(root, p).catch(() => null);
        if (c === null) continue;
        seen.set(p, c);
        blocks.push(`<file path="${p}">\n${c.length > 24000 ? c.slice(0, 24000) + "\n…(truncated — use read_file for the rest)" : c}\n</file>`);
      }
      return runAgentWithDisplay(`${text}\n\nAttached files:\n${blocks.join("\n\n")}`, text, paths.map((p) => `@${p}`), images);
    }
  }
  return runAgent(text, undefined, images);
}

/**
 * Undo every file change since a message of yours. chatToo also removes that message and everything
 * after it from the conversation (the model forgets it); otherwise the model is told about the undo.
 */
export async function rewind(userItemId: string, chatToo: boolean): Promise<number> {
  const st = useCode.getState();
  if (!st.root) return 0;
  if (st.running) stopAgent();
  const idx = st.items.findIndex((i) => i.id === userItemId);
  if (idx < 0) return 0;
  const restore = new Map<string, string | null>();
  for (const it of st.items.slice(idx)) if (it.kind === "user" && it.checkpoint) for (const [p, c] of Object.entries(it.checkpoint)) if (!restore.has(p)) restore.set(p, c);
  for (const [p, c] of restore) {
    if (c === null) await fsApi.prog(st.root, "rm", ["-f", "--", p]).catch(() => {});
    else await fsApi.write(st.root, p, c);
    seen.delete(p);
    reloadIfOpen(p);
  }
  const u = st.items[idx] as Extract<Item, { kind: "user" }>;
  if (chatToo) {
    useCode.setState({ items: st.items.slice(0, idx), api: st.api.slice(0, u.apiIndex ?? st.api.length), plan: [], taskStats: null });
  } else {
    useCode.setState({
      items: st.items.map((i, k) => (k >= idx && i.kind === "user" ? { ...i, checkpoint: undefined } : i)),
      api: [...st.api, { role: "user", content: `[The user undid all file changes made since their message "${u.text.slice(0, 120)}". ${restore.size} file(s) are back to their earlier state — re-read files before editing them.]` }],
    });
    note(`Rewound ${restore.size} file${restore.size === 1 ? "" : "s"} to before “${u.text.slice(0, 50)}”`, [...restore.keys()].join("\n"));
  }
  useCode.setState({ gitTick: Date.now(), treeTick: Date.now() });
  persistSession();
  return restore.size;
}

/** /compact: summarize the conversation now. */
export async function compactNow() {
  const st = useCode.getState();
  const base = useStore.getState().baseUrl("chat");
  if (!base || st.running) return;
  const api = [...st.api];
  if (api.length < 4) return note("Nothing to compact yet");
  let taskIdx = 0;
  for (let i = api.length - 1; i >= 0; i--) if (api[i].role === "user") {
    taskIdx = i;
    break;
  }
  const tid = uid();
  const before = Math.round(JSON.stringify(api).length / 3.2);
  pushItem({ kind: "tool", id: tid, name: "compact", args: {}, status: "running", summary: "Summarizing the conversation…" });
  try {
    const next = await compactHistory(base, api, taskIdx, new AbortController().signal, tid);
    if (!next) return patchItem(tid, { status: "done", summary: "Nothing older to compact" });
    useCode.setState({ api: next });
    patchItem(tid, { status: "done", summary: `Compacted memory: ~${(before / 1000).toFixed(1)}k → ~${(JSON.stringify(next).length / 3200).toFixed(1)}k tokens` });
    persistSession();
  } catch (e) {
    patchItem(tid, { status: "error", summary: "Could not compact", output: String(e) });
  }
}

/* ---------------- git helpers ---------------- */

export async function aiCommitMessage(root: string, onText: (t: string) => void): Promise<string> {
  const app = useStore.getState();
  const base = app.baseUrl("chat");
  if (!base) throw new Error(app.settings.lang === "de" ? "Kein Modell geladen" : "No model loaded");
  let diff = (await git(root, "diff", "--cached")).output;
  if (!diff.trim()) diff = (await git(root, "diff", "HEAD")).output;
  const status = (await git(root, "status", "--short")).output;
  if (!diff.trim() && !status.trim()) throw new Error("Nothing to commit");
  const r = await streamCompletion(
    base,
    {
      model: "local",
      messages: [
        {
          role: "system",
          content:
            "Write a git commit message for these changes. First line: imperative summary, max 72 characters. Then, if useful, a blank line and 1-5 short bullet points. Output ONLY the message, no quotes, no code fences.",
        },
        { role: "user", content: `git status:\n${status}\n\ndiff:\n${diff.slice(0, 16000)}` },
      ],
      temperature: 0.3,
      max_tokens: 300,
      chat_template_kwargs: { enable_thinking: false },
    },
    new AbortController().signal,
    (c) => onText(c),
  );
  return r.content.trim().replace(/^```\w*\n?|```$/g, "").trim();
}
