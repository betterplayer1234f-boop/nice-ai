import Dexie, { type Table } from "dexie";

export type Role = "user" | "assistant" | "system" | "tool";

export interface Attachment {
  name: string;
  text: string;
  chars: number;
}

export interface ToolStep {
  id: string;
  name: string;
  args: string;
  result?: string;
  image?: string;
  status: "running" | "done" | "error";
}

export interface Source {
  n: number;
  title: string;
  url?: string;
  snippet: string;
}

export interface MsgStats {
  promptTokens?: number;
  tokens?: number;
  tps?: number;
  promptTps?: number;
  ms?: number;
  thinkMs?: number;
}

export interface Message {
  id: string;
  chatId: string;
  parentId: string | null;
  role: Role;
  content: string;
  reasoning?: string;
  images?: string[];
  files?: Attachment[];
  steps?: ToolStep[];
  sources?: Source[];
  stats?: MsgStats;
  model?: string;
  error?: string;
  createdAt: number;
}

export interface Params {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  repeat_penalty?: number;
  presence_penalty?: number;
  frequency_penalty?: number;
  max_tokens?: number;
  seed?: number;
}

export interface Chat {
  id: string;
  title: string;
  folderId?: string | null;
  pinned?: boolean;
  personaId?: string | null;
  systemPrompt?: string;
  params?: Params;
  kbIds?: string[];
  web?: boolean;
  pc?: boolean;
  thinking?: boolean;
  leafId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface Folder {
  id: string;
  name: string;
  createdAt: number;
  open?: boolean;
}

export interface Persona {
  id: string;
  name: string;
  emoji: string;
  description?: string;
  systemPrompt: string;
  params?: Params;
  builtin?: boolean;
  createdAt: number;
}

export interface KB {
  id: string;
  name: string;
  embedModel?: string | null;
  createdAt: number;
}

export interface Doc {
  id: string;
  kbId: string;
  name: string;
  chars: number;
  chunks: number;
  embedded: boolean;
  createdAt: number;
}

export interface Chunk {
  id: string;
  kbId: string;
  docId: string;
  idx: number;
  text: string;
  emb?: number[];
}

export interface CodeSession {
  id: string; // session id (older versions: the project root)
  root?: string;
  title?: string;
  items: unknown[];
  api: unknown[];
  updatedAt: number;
}

export interface Creation {
  id: string;
  kind: "image" | "video";
  model: string; // create model id
  prompt: string;
  negative: string;
  params: Record<string, unknown>;
  paths: string[];
  seeds: (number | null)[];
  input?: string; // path of the start/reference picture
  ms?: number;
  fav?: boolean;
  createdAt: number;
}

export interface PromptTpl {
  id: string;
  trigger: string;
  title: string;
  text: string;
  createdAt: number;
}

class NiceDB extends Dexie {
  chats!: Table<Chat, string>;
  messages!: Table<Message, string>;
  folders!: Table<Folder, string>;
  personas!: Table<Persona, string>;
  kbs!: Table<KB, string>;
  docs!: Table<Doc, string>;
  chunks!: Table<Chunk, string>;
  prompts!: Table<PromptTpl, string>;
  codeSessions!: Table<CodeSession, string>;
  creations!: Table<Creation, string>;

  constructor() {
    super("niceai");
    this.version(1).stores({
      chats: "id, updatedAt, folderId, pinned",
      messages: "id, chatId, parentId, createdAt",
      folders: "id, createdAt",
      personas: "id, createdAt",
      kbs: "id, createdAt",
      docs: "id, kbId, createdAt",
      chunks: "id, kbId, docId",
      prompts: "id, trigger",
    });
    this.version(2).stores({ codeSessions: "id, updatedAt" });
    this.version(3).stores({ creations: "id, createdAt, kind" });
    // several Code sessions per project
    this.version(4).stores({ codeSessions: "id, updatedAt, root" });
  }
}

export const db = new NiceDB();

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

const BUILTIN_PERSONAS: Omit<Persona, "createdAt">[] = [
  {
    id: "p-assistant",
    name: "Assistant",
    emoji: "✨",
    description: "Helpful general assistant",
    systemPrompt: "You are a helpful, direct and knowledgeable assistant. Answer clearly. Use markdown when it helps.",
    builtin: true,
  },
  {
    id: "p-coder",
    name: "Coder",
    emoji: "🧑‍💻",
    description: "Senior software engineer",
    systemPrompt:
      "You are an expert senior software engineer. Write correct, clean, complete code. Explain briefly, then give code in fenced blocks with the language set. When asked for a web page or UI, give one self-contained HTML file.",
    params: { temperature: 0.4 },
    builtin: true,
  },
  {
    id: "p-writer",
    name: "Storyteller",
    emoji: "📖",
    description: "Creative fiction writer",
    systemPrompt:
      "You are a vivid, imaginative fiction writer. Write immersive prose with strong characters, sensory detail and natural dialogue. Never break the story to lecture.",
    params: { temperature: 0.95, min_p: 0.05 },
    builtin: true,
  },
  {
    id: "p-translator",
    name: "Translator",
    emoji: "🌍",
    description: "German ⇄ English and more",
    systemPrompt:
      "You are a professional translator. Translate the user's text. If it is German, translate to English; otherwise translate to German. Keep tone and formatting. Output only the translation.",
    params: { temperature: 0.2 },
    builtin: true,
  },
  {
    id: "p-teacher",
    name: "Simple explainer",
    emoji: "🎓",
    description: "Explains anything in simple words",
    systemPrompt:
      "You explain things in very simple words, short sentences and with everyday examples. No jargon. If you must use a technical word, explain it right away. Use numbered steps for instructions.",
    builtin: true,
  },
];

const BUILTIN_PROMPTS: Omit<PromptTpl, "createdAt">[] = [
  { id: "t-sum", trigger: "summarize", title: "Summarize", text: "Summarize the following in a few clear bullet points:\n\n" },
  { id: "t-explain", trigger: "explain", title: "Explain simply", text: "Explain this in simple words, step by step:\n\n" },
  { id: "t-fix", trigger: "fix", title: "Fix my code", text: "Find and fix the bugs in this code. Show the corrected code and say what was wrong:\n\n```\n\n```" },
  { id: "t-de", trigger: "de", title: "Translate to German", text: "Translate to German:\n\n" },
  { id: "t-en", trigger: "en", title: "Translate to English", text: "Translate to English:\n\n" },
  { id: "t-mail", trigger: "mail", title: "Write an email", text: "Write a short, friendly email about: " },
  { id: "t-html", trigger: "web", title: "Build a web page", text: "Build a complete, beautiful single-file HTML page (inline CSS + JS) for: " },
];

export async function seedDefaults() {
  const now = Date.now();
  await db.transaction("rw", db.personas, db.prompts, async () => {
    for (const p of BUILTIN_PERSONAS) {
      if (!(await db.personas.get(p.id))) await db.personas.put({ ...p, createdAt: now });
    }
    if ((await db.prompts.count()) === 0) {
      await db.prompts.bulkPut(BUILTIN_PROMPTS.map((p) => ({ ...p, createdAt: now })));
    }
  });
}

/** Path from root to the chat's current leaf. */
export async function chatPath(chat: Chat): Promise<Message[]> {
  const all = await db.messages.where("chatId").equals(chat.id).toArray();
  return pathFrom(all, chat.leafId ?? null);
}

export function pathFrom(all: Message[], leafId: string | null): Message[] {
  const byId = new Map(all.map((m) => [m.id, m]));
  let leaf = leafId ? byId.get(leafId) : undefined;
  if (!leaf && all.length) leaf = [...all].sort((a, b) => b.createdAt - a.createdAt)[0];
  const out: Message[] = [];
  let cur = leaf;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/** Deepest newest descendant of a message (to switch branches). */
export function deepestLeaf(all: Message[], startId: string): string {
  let cur = startId;
  for (;;) {
    const kids = all.filter((m) => m.parentId === cur).sort((a, b) => b.createdAt - a.createdAt);
    if (!kids.length) return cur;
    cur = kids[0].id;
  }
}

export async function deleteChat(id: string) {
  await db.transaction("rw", db.chats, db.messages, async () => {
    await db.messages.where("chatId").equals(id).delete();
    await db.chats.delete(id);
  });
}
