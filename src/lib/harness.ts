// Coding-harness helpers: project memory, permissions, slash commands, syntax checks, history, export.
import { invoke } from "@tauri-apps/api/core";

interface RunResult {
  code: number | null;
  output: string;
  timed_out: boolean;
}
const read = (root: string, path: string) => invoke<string>("fs_read", { root, path });
const exists = (root: string, path: string) => invoke<boolean>("fs_exists", { root, path }).catch(() => false);
const write = (root: string, path: string, contents: string) => invoke<void>("fs_write", { root, path, contents });
const prog = (cwd: string, program: string, args: string[], timeoutSecs = 20) => invoke<RunResult>("run_program", { cwd, program, args, timeoutSecs });

/* ---------------- project memory (NICEAI.md, like CLAUDE.md) ---------------- */

export const MEMORY_FILE = "NICEAI.md";
const MEMORY_FILES = [MEMORY_FILE, "CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md"];

/** Instructions the project keeps for AI agents (NICEAI.md first; CLAUDE.md / AGENTS.md are read too). */
export async function projectMemory(root: string): Promise<{ text: string; files: string[] }> {
  const parts: string[] = [];
  const files: string[] = [];
  for (const f of MEMORY_FILES) {
    if (!(await exists(root, f))) continue;
    try {
      const t = (await read(root, f)).trim();
      if (!t) continue;
      files.push(f);
      parts.push(`<project-instructions file="${f}">\n${t.length > 12000 ? t.slice(0, 12000) + "\n…(truncated)" : t}\n</project-instructions>`);
    } catch {
      /* unreadable */
    }
  }
  return { text: parts.join("\n\n"), files };
}

/** "# always use pnpm" → appended to NICEAI.md under "Notes". */
export async function addMemoryNote(root: string, note: string): Promise<void> {
  const line = `- ${note.trim()}`;
  let text = (await exists(root, MEMORY_FILE)) ? await read(root, MEMORY_FILE) : `# ${root.split("/").pop()}\n\nInstructions for AI coding agents working in this project.\n`;
  if (!/^## Notes\s*$/m.test(text)) text = text.replace(/\s*$/, "\n\n## Notes\n");
  text = text.replace(/\s*$/, "\n") + line + "\n";
  await write(root, MEMORY_FILE, text);
}

/* ---------------- permissions ---------------- */

/** Commands that always ask, even in Auto mode. */
const DANGER: [RegExp, string][] = [
  [/\brm\s+(-[a-zA-Z]*[rR][a-zA-Z]*\s+|--recursive\s+)/, "deletes files recursively"],
  [/\bsudo\b|\bpkexec\b|\bdoas\b/, "runs as administrator"],
  [/\bgit\s+push\b[^|;&]*(\s-f\b|--force)/, "force-pushes (can overwrite others' work)"],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s|restore\s+\.)/, "throws away uncommitted changes"],
  [/\b(mkfs|fdisk|parted|wipefs)\b|\bdd\s+[^|]*\bof=\/dev\//, "writes to disks"],
  [/>\s*\/dev\/(sd|nvme|hd)/, "writes to a disk device"],
  [/\bchmod\s+(-R\s+)?[0-7]*777\b|\bchown\s+-R\b/, "changes permissions widely"],
  [/(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, "runs a script from the internet"],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, "fork bomb"],
  [/\b(shutdown|reboot|poweroff|systemctl\s+(stop|disable|mask))\b/, "affects the whole system"],
  [/\bnpm\s+publish\b|\bcargo\s+publish\b|\btwine\s+upload\b/, "publishes a package"],
];
export function dangerOf(cmd: string): string | null {
  for (const [re, why] of DANGER) if (re.test(cmd)) return why;
  return null;
}

/** The part of a command an "Always allow" rule remembers: "npm run lint" → "npm run", "cargo check --all" → "cargo check". */
export function commandPrefix(cmd: string): string {
  const w = cmd.trim().split(/\s+/);
  const n = (k: number) => w.slice(0, Math.min(k, w.length)).join(" ");
  // package scripts: the script itself ("npm run lint", not every npm script)
  if (["npm", "pnpm", "yarn", "bun"].includes(w[0]) && w[1] === "run" && w[2]) return n(3);
  // interpreters: the module or script ("python3 -m pytest", "node build.js"), never the bare interpreter
  if (["python", "python3", "uv", "node", "deno"].includes(w[0])) return w[1] === "-m" && w[2] ? n(3) : w[1] && !w[1].startsWith("-") ? n(2) : n(1);
  const two = ["npm", "pnpm", "yarn", "bun", "npx", "cargo", "git", "go", "pip", "make", "docker", "deno"];
  return n(two.includes(w[0]) && w[1] && !w[1].startsWith("-") ? 2 : 1);
}
const allowKey = (root: string) => `niceai-allow:${root}`;
export function allowedPrefixes(root: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(allowKey(root)) ?? "[]");
  } catch {
    return [];
  }
}
export function allowCommand(root: string, cmd: string): string {
  const p = commandPrefix(cmd);
  const list = [...new Set([...allowedPrefixes(root), p])];
  localStorage.setItem(allowKey(root), JSON.stringify(list));
  return p;
}
export function removeAllowed(root: string, prefix: string) {
  localStorage.setItem(allowKey(root), JSON.stringify(allowedPrefixes(root).filter((p) => p !== prefix)));
}
/** Allowed when every part of a chained command (&&, ;, |) starts with an allowed prefix. */
export function isAllowed(root: string, cmd: string): boolean {
  const list = allowedPrefixes(root);
  if (!list.length || dangerOf(cmd)) return false;
  const parts = cmd.split(/&&|\|\||;|\|/).map((p) => p.trim()).filter(Boolean);
  return parts.every((p) => list.some((a) => p === a || p.startsWith(a + " ")));
}

/* ---------------- instant syntax check after a write ---------------- */

let tools: Record<string, boolean> | null = null;
async function has(root: string, cmd: string) {
  tools ??= {};
  if (!(cmd in tools)) tools[cmd] = ((await prog(root, "bash", ["-lc", `command -v ${cmd}`], 5).catch(() => null))?.code ?? 1) === 0;
  return tools[cmd];
}

/** "" when fine or not checkable, otherwise a short error report the agent sees right after its edit. */
export async function syntaxCheck(root: string, path: string, content: string): Promise<string> {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  try {
    if (ext === "json" && !path.endsWith("tsconfig.json")) {
      JSON.parse(content);
      return "";
    }
    let r: RunResult | null = null;
    if (["js", "mjs", "cjs"].includes(ext) && (await has(root, "node"))) r = await prog(root, "node", ["--check", path], 15);
    else if (ext === "py" && (await has(root, "python3"))) r = await prog(root, "python3", ["-c", "import ast,sys; ast.parse(open(sys.argv[1]).read(), sys.argv[1])", path], 15);
    else if (ext === "sh" && (await has(root, "bash"))) r = await prog(root, "bash", ["-n", path], 10);
    if (!r || r.code === 0) return "";
    const msg = r.output.trim().split("\n").filter((l) => l.trim()).slice(-6).join("\n");
    return `⚠ Syntax error in ${path} — fix it now:\n${msg}`;
  } catch (e) {
    return `⚠ Invalid JSON in ${path}: ${(e as Error).message}`;
  }
}

/* ---------------- custom slash commands (.niceai/commands/*.md) ---------------- */

export interface SlashCommand {
  name: string;
  description: string;
  custom?: boolean;
}

export const BUILTIN_COMMANDS: SlashCommand[] = [
  { name: "init", description: "Explore the project and write NICEAI.md (project memory)" },
  { name: "plan", description: "Plan first: research read-only, then show a plan to approve" },
  { name: "review", description: "Review my uncommitted changes" },
  { name: "fix", description: "Run the project checks and fix every error" },
  { name: "test", description: "Write and run tests for the important logic" },
  { name: "commit", description: "Commit my changes with a good message" },
  { name: "compact", description: "Summarize the conversation to free memory" },
  { name: "undo", description: "Undo the file changes of the last task" },
  { name: "memory", description: "Open NICEAI.md (project memory)" },
  { name: "cost", description: "Tokens, speed and API cost of this session" },
  { name: "clear", description: "Start a new session" },
  { name: "export", description: "Save this session as Markdown" },
  { name: "help", description: "Show all commands and shortcuts" },
];

export async function customCommands(root: string): Promise<SlashCommand[]> {
  try {
    const entries = await invoke<{ name: string; dir: boolean }[]>("fs_list", { path: `${root}/.niceai/commands` });
    const out: SlashCommand[] = [];
    for (const e of entries.filter((e) => !e.dir && e.name.endsWith(".md")).slice(0, 40)) {
      const name = e.name.replace(/\.md$/, "").toLowerCase().replace(/[^\w-]/g, "-");
      const text = await read(root, `.niceai/commands/${e.name}`).catch(() => "");
      const first = text.replace(/^---[\s\S]*?---\s*/, "").split("\n").find((l) => l.trim()) ?? "";
      out.push({ name, description: first.replace(/^#+\s*/, "").slice(0, 80) || "custom command", custom: true });
    }
    return out;
  } catch {
    return [];
  }
}

/** Text of a custom command with $ARGUMENTS filled in. */
export async function customCommandText(root: string, name: string, args: string): Promise<string | null> {
  const entries = await invoke<{ name: string }[]>("fs_list", { path: `${root}/.niceai/commands` }).catch(() => []);
  const file = entries.find((e) => e.name.replace(/\.md$/, "").toLowerCase().replace(/[^\w-]/g, "-") === name);
  if (!file) return null;
  const text = (await read(root, `.niceai/commands/${file.name}`)).replace(/^---[\s\S]*?---\s*/, "");
  return text.includes("$ARGUMENTS") ? text.replaceAll("$ARGUMENTS", args) : args ? `${text}\n\n${args}` : text;
}

/* ---------------- prompt history (↑ / ↓) ---------------- */

const histKey = (root: string) => `niceai-prompts:${root}`;
export function promptHistory(root: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(histKey(root)) ?? "[]");
  } catch {
    return [];
  }
}
export function rememberPrompt(root: string, text: string) {
  const t = text.trim();
  if (!t) return;
  const list = [t, ...promptHistory(root).filter((x) => x !== t)].slice(0, 60);
  localStorage.setItem(histKey(root), JSON.stringify(list));
}

/* ---------------- desktop notification ---------------- */

/** Only when NiceAI is not in front — you are probably doing something else. */
export function notify(title: string, body: string) {
  if (document.hasFocus()) return;
  prog("/", "notify-send", ["-a", "NiceAI", "-i", "dialog-information", title, body.slice(0, 200)], 5).catch(() => {});
}

/* ---------------- @file mentions ---------------- */

/** "@src/app.ts" tokens in a message that point to real project files. */
export function mentionedPaths(text: string, files: Set<string>): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(^|\s)@([\w./-]+[\w-])/g)) if (files.has(m[2]) && !out.includes(m[2])) out.push(m[2]);
  return out;
}
