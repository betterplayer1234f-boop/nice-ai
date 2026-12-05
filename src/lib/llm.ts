import { db, uid, type Chat, type Message, type Params, type Source, type ToolStep, pathFrom } from "./db";
import { backToChat } from "./create";
import { useStore } from "./store";
import { BASIC_TOOLS, WEB_TOOLS, runTool, type ToolDef } from "./tools";
import { PC_TOOLS, isPcTool, pcSystemPrompt, runPcTool } from "./pc";
import { retrieve } from "./rag";
import { speak } from "./voice";

type ApiContent = string | ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];
interface ApiMsg {
  role: string;
  content: ApiContent | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  reasoning_content?: string;
}

/** Shown when an answer ran out of context ("memory") even after NiceAI tried to make room. */
export function memoryFullMsg(where: "chat" | "code" = "chat") {
  const st = useStore.getState();
  const n = Math.round((st.engines.chat?.nCtx ?? 0) / 1024);
  const de = st.settings.lang === "de";
  if (where === "code")
    return de
      ? `Das Gedächtnis des Modells (${n}k Tokens) ist voll – auch nach dem Zusammenfassen. Starte eine neue Sitzung (+), stell die Denktiefe niedriger, oder gib dem Modell mehr Kontext (Modelle → Einstellungen, z. B. 128k).`
      : `The model's memory (${n}k tokens) is full — even after summarizing. Start a new session (+), lower the thinking depth, or give the model more context (Models → settings, e.g. 128k).`;
  return de
    ? `Das Gedächtnis des Modells (${n}k Tokens) ist voll. Starte einen neuen Chat, stell die Denktiefe niedriger, oder gib dem Modell mehr Kontext (Modelle → Einstellungen).`
    : `The model's memory (${n}k tokens) is full. Start a new chat, lower the thinking depth, or give the model more context (Models → settings).`;
}

/** True when the tail of the text already appeared several times → the model is stuck in a loop. */
export function isLooping(text: string, times = 3, tail = 220): boolean {
  if (text.length < tail * times + 400) return false;
  const end = text.slice(-tail);
  let n = 0;
  let i = -1;
  while ((i = text.indexOf(end, i + 1)) !== -1) if (++n >= times) return true;
  return false;
}

/** Rough token estimate: ~3.2 characters per token, ~1200 tokens per image. */
function msgTokens(m: ApiMsg): number {
  const c = m.content;
  let chars = 0;
  let imgs = 0;
  if (typeof c === "string") chars = c.length;
  else if (Array.isArray(c)) for (const p of c) p.type === "image_url" ? imgs++ : (chars += (p as { text: string }).text.length);
  chars += JSON.stringify(m.tool_calls ?? "").length + (m.reasoning_content?.length ?? 0);
  return chars / 3.2 + imgs * 1200;
}

/**
 * Make the history fit: leave room for the answer (40% of memory, at least 4k tokens).
 * 1) shorten old long answers/tool results, 2) drop the oldest messages. The system prompt
 * and the newest user message always stay. Returns true when something was shortened.
 */
function fitHistory(msgs: ApiMsg[], nCtx: number, fixedChars: number): boolean {
  const budget = nCtx - Math.max(4096, nCtx * 0.4) - fixedChars / 3.2;
  const total = () => msgs.reduce((a, m) => a + msgTokens(m), 0);
  if (total() <= budget) return false;
  const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
  // pass 1: shorten old big messages (oldest first)
  for (let i = 1; i < lastUser && total() > budget; i++) {
    const m = msgs[i];
    if (typeof m.content === "string" && m.content.length > 600) {
      m.content = m.content.slice(0, 400) + "\n…[older part shortened to save memory]";
    } else if (Array.isArray(m.content)) {
      m.content = m.content.map((p) => (p.type === "image_url" ? { type: "text" as const, text: "[older image removed]" } : p));
    }
    delete m.reasoning_content;
  }
  // pass 2: drop the oldest messages entirely
  while (total() > budget && msgs.length > 2 && msgs.map((m) => m.role).lastIndexOf("user") > 1) {
    msgs.splice(1, 1);
    // never start the history with an orphan tool result
    while (msgs[1] && msgs[1].role === "tool") msgs.splice(1, 1);
  }
  return true;
}

/** WebKit says "Load failed" when the engine connection breaks (usually: engine crashed). */
export function friendlyError(e: unknown): string {
  const msg = String((e as Error)?.message ?? e);
  if (/load failed|failed to fetch|networkerror|network error|connection/i.test(msg)) {
    return useStore.getState().settings.lang === "de"
      ? "Die Verbindung zur KI-Engine ist abgebrochen (meist: Grafikspeicher voll). Sie startet automatisch neu – schreib danach „weiter“."
      : "Lost the connection to the AI engine (usually: graphics memory full). It restarts automatically – then type \"continue\".";
  }
  return msg;
}

/**
 * Thinking depth → the model's reasoning_effort. Models name their levels differently
 * (Qwen3.8: xhigh/medium/low, Qwen4: xhigh/high/low/off), so use the levels the loaded
 * model's chat template accepts (read at load time) and pick the closest one.
 */
const EFFORT_PREF: Record<string, string[]> = {
  high: ["xhigh", "high", "medium"],
  medium: ["medium", "high", "low"],
  low: ["low", "minimal", "medium"],
};
export const effort = (d?: string) => {
  const depth = d === "high" || d === "low" ? d : "medium";
  const supported = useStore.getState().engines.chat?.efforts;
  if (supported?.length) return EFFORT_PREF[depth].find((e) => supported.includes(e)) ?? supported[0];
  return depth === "high" ? "xhigh" : depth;
};
export const thinkingKwargs = (enabled: boolean, depth?: string) =>
  enabled ? { enable_thinking: true, reasoning_effort: effort(depth) } : { enable_thinking: false };

const controllers = new Map<string, AbortController>();
export const isGenerating = (chatId: string) => controllers.has(chatId);
const setGen = (id: string, v: boolean) => useStore.getState().setGenerating(id, v);
export function stopGeneration(chatId: string) {
  controllers.get(chatId)?.abort();
}

function userContent(m: Message): ApiContent {
  let text = m.content;
  if (m.files?.length) {
    const blocks = m.files.map((f) => `<file name="${f.name}">\n${f.text}\n</file>`).join("\n\n");
    text = `${blocks}\n\n${text}`;
  }
  if (m.images?.length) {
    return [...m.images.map((url) => ({ type: "image_url" as const, image_url: { url } })), { type: "text" as const, text }];
  }
  return text;
}

async function resolveSystem(chat: Chat): Promise<{ system: string; params: Params }> {
  const s = useStore.getState().settings;
  const persona = await db.personas.get(chat.personaId ?? s.defaultPersona);
  let system = chat.systemPrompt?.trim() || persona?.systemPrompt || "";
  const now = new Date();
  const lang = s.lang === "de" ? "The user's interface language is German." : "";
  system = `${system}\n\nCurrent date: ${now.toDateString()}. ${lang}`.trim();
  const params = { ...s.sampling, ...(persona?.params ?? {}), ...(chat.params ?? {}) };
  return { system, params };
}

export function headers(): Record<string, string> {
  const k = useStore.getState().settings.apiKey;
  return { "Content-Type": "application/json", ...(k ? { Authorization: `Bearer ${k}` } : {}) };
}

export interface StreamResult {
  content: string;
  reasoning: string;
  toolCalls: { id: string; name: string; arguments: string }[];
  timings?: { prompt_n?: number; cache_n?: number; predicted_n?: number; predicted_per_second?: number; prompt_per_second?: number; predicted_ms?: number; prompt_ms?: number };
  finish?: string;
}

export async function streamCompletion(
  base: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  onDelta: (content: string, reasoning: string) => void,
  onTool?: (calls: { name: string; arguments: string }[]) => void,
  /** another server (e.g. a remote subagent): its own key only — never send ours to another machine */
  remote?: { key?: string },
): Promise<StreamResult> {
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: remote ? { "Content-Type": "application/json", ...(remote.key ? { Authorization: `Bearer ${remote.key}` } : {}) } : headers(),
    body: JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true }, timings_per_token: false }),
    signal,
  });
  if (!res.ok || !res.body) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      msg = j?.error?.message ?? msg;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const out: StreamResult = { content: "", reasoning: "", toolCalls: [] };
  const tc: Record<number, { id: string; name: string; arguments: string }> = {};
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      let j: any;
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      if (j.error) throw new Error(j.error.message ?? "stream error");
      if (j.timings) out.timings = j.timings;
      const ch = j.choices?.[0];
      if (!ch) continue;
      if (ch.finish_reason) out.finish = ch.finish_reason;
      const d = ch.delta ?? {};
      if (d.reasoning_content) out.reasoning += d.reasoning_content;
      if (d.content) out.content += d.content;
      if (d.tool_calls) {
        for (const t of d.tool_calls) {
          const i = t.index ?? 0;
          tc[i] ??= { id: t.id ?? `call_${uid()}`, name: "", arguments: "" };
          if (t.id) tc[i].id = t.id;
          if (t.function?.name) tc[i].name += t.function.name;
          if (t.function?.arguments) tc[i].arguments += t.function.arguments;
        }
        onTool?.(Object.values(tc));
      }
      if (d.content || d.reasoning_content) onDelta(out.content, out.reasoning);
    }
  }
  out.toolCalls = Object.values(tc).filter((t) => t.name);
  return out;
}

/**
 * Generate an assistant reply as a child of `parentId` (a user message).
 */
export async function generate(chatId: string, parentId: string) {
  const st = useStore.getState();
  let base = st.baseUrl("chat");
  // the image engine may hold the graphics card: switch back to the chat model
  if (!base && (await backToChat())) base = useStore.getState().baseUrl("chat");
  if (!base) {
    st.toast(st.settings.lang === "de" ? "Kein Modell geladen" : "No model loaded", "error");
    return;
  }
  const chat = await db.chats.get(chatId);
  if (!chat) return;
  const all = await db.messages.where("chatId").equals(chatId).toArray();
  const history = pathFrom(all, parentId);
  const { system, params } = await resolveSystem(chat);
  const settings = st.settings;

  const asst: Message = {
    id: uid(),
    chatId,
    parentId,
    role: "assistant",
    content: "",
    reasoning: "",
    steps: [],
    sources: [],
    model: st.engines.chat?.model?.split("/").pop(),
    createdAt: Date.now(),
  };
  await db.messages.add(asst);
  await db.chats.update(chatId, { leafId: asst.id, updatedAt: Date.now() });

  const ctrl = new AbortController();
  controllers.set(chatId, ctrl);
  setGen(chatId, true);
  const t0 = performance.now();
  let thinkEnd = 0;

  // Knowledge base retrieval for the last user message
  const sources: Source[] = [];
  let ragBlock = "";
  const lastUser = history[history.length - 1];
  if (chat.kbIds?.length && lastUser?.role === "user") {
    try {
      const hits = await retrieve(chat.kbIds, lastUser.content, settings.ragTopK);
      if (hits.length) {
        ragBlock = hits
          .map((h, i) => {
            sources.push({ n: i + 1, title: h.docName, snippet: h.text.slice(0, 240) });
            return `[${i + 1}] (${h.docName})\n${h.text}`;
          })
          .join("\n\n");
      }
    } catch (e) {
      st.toast(`Knowledge: ${e}`, "error");
    }
  }

  const msgs: ApiMsg[] = [];
  let sys = system;
  if (ragBlock) {
    sys += `\n\nUse these excerpts from the user's documents when relevant. Cite them like [1], [2].\n<documents>\n${ragBlock}\n</documents>`;
  }
  const tools: ToolDef[] = [];
  if (chat.web) tools.push(...WEB_TOOLS);
  if (chat.pc) tools.push(...PC_TOOLS);
  if (settings.toolsEnabled && tools.length) tools.push(...BASIC_TOOLS);
  if (chat.web) {
    sys += "\n\nYou can search the web with tools. Search when the question needs current or specific facts, read good pages with fetch_url, then answer and cite sources like [1].";
  }
  if (chat.pc) sys += pcSystemPrompt();
  if (sys) msgs.push({ role: "system", content: sys });
  for (const m of history) {
    if (m.role === "user") msgs.push({ role: "user", content: userContent(m) });
    else if (m.role === "assistant" && (m.content || !m.error)) msgs.push({ role: "assistant", content: m.content });
  }

  const steps: ToolStep[] = [];
  let content = "";
  let reasoning = "";
  let timer: ReturnType<typeof setTimeout> | 0 = 0;
  let tokensSeen = 0;
  const flush = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = 0;
      db.messages.update(asst.id, { content, reasoning, steps: [...steps], sources: [...sources] });
    }, 85);
  };

  const body: Record<string, unknown> = {
    model: "local",
    messages: msgs,
    temperature: params.temperature,
    top_p: params.top_p,
    top_k: params.top_k,
    min_p: params.min_p,
    repeat_penalty: params.repeat_penalty,
    presence_penalty: params.presence_penalty,
    frequency_penalty: params.frequency_penalty,
    seed: params.seed !== undefined && params.seed >= 0 ? params.seed : undefined,
    max_tokens: params.max_tokens && params.max_tokens > 0 ? params.max_tokens : undefined,
    chat_template_kwargs: thinkingKwargs(chat.thinking ?? settings.thinking, settings.thinkDepth),
  };
  if (tools.length) body.tools = tools;
  // keep the conversation inside the model's memory: shorten / drop the oldest messages first
  if (fitHistory(msgs, st.engines.chat?.nCtx ?? 16384, JSON.stringify(tools).length + sys.length)) {
    st.toast(settings.lang === "de" ? "Ältere Nachrichten wurden gekürzt, damit sie ins Gedächtnis passen." : "Older messages were shortened to fit the model's memory.", "info");
  }

  let finalTimings: StreamResult["timings"];
  let promptTokens = 0;
  let totalTokens = 0;
  try {
    for (let round = 0; round < (chat.pc ? 20 : 8); round++) {
      if (round > 0) fitHistory(msgs, st.engines.chat?.nCtx ?? 16384, JSON.stringify(tools).length + sys.length);
      const prevContent = content;
      const prevReasoning = reasoning;
      const roundCtrl = new AbortController();
      const onStop = () => roundCtrl.abort();
      ctrl.signal.addEventListener("abort", onStop);
      let looped = false;
      let r: StreamResult;
      try {
        r = await streamCompletion(base, body, roundCtrl.signal, (c, rs) => {
          content = prevContent + (prevContent && c ? "\n\n" : "") + c;
          reasoning = prevReasoning + (prevReasoning && rs ? "\n\n" : "") + rs;
          if (c && !thinkEnd) thinkEnd = performance.now();
          tokensSeen++;
          const el = (performance.now() - t0) / 1000;
          if (tokensSeen % 4 === 0 && el > 0.5) useStore.getState().setTps(tokensSeen / el, true);
          if (!looped && tokensSeen % 8 === 0 && (isLooping(rs) || isLooping(c, 5))) {
            looped = true;
            roundCtrl.abort();
          }
          flush();
        });
      } catch (e) {
        ctrl.signal.removeEventListener("abort", onStop);
        const kw = body.chat_template_kwargs as { enable_thinking?: boolean };
        if (looped && !ctrl.signal.aborted && kw.enable_thinking !== false) {
          // stuck in a thinking loop: drop the half answer and answer again without thinking
          content = prevContent;
          reasoning = (reasoning + "\n\n[" + (useStore.getState().settings.lang === "de" ? "Gedankenschleife erkannt – antworte ohne Nachdenken" : "Thinking loop detected – answering without thinking") + "]").slice(-20000);
          body.chat_template_kwargs = thinkingKwargs(false);
          round--;
          continue;
        }
        if (looped && !ctrl.signal.aborted) throw new Error(useStore.getState().settings.lang === "de" ? "Das Modell wiederholt sich ständig. Versuch es nochmal oder formuliere die Frage anders." : "The model keeps repeating itself. Try again or rephrase the question.");
        throw e;
      }
      ctrl.signal.removeEventListener("abort", onStop);
      finalTimings = r.timings ?? finalTimings;
      if (r.finish === "length" && !(params.max_tokens && params.max_tokens > 0)) {
        await db.messages.update(asst.id, { error: memoryFullMsg() });
        break;
      }
      promptTokens = r.timings?.prompt_n ? (r.timings.prompt_n ?? 0) : promptTokens;
      totalTokens += r.timings?.predicted_n ?? 0;
      if (!r.toolCalls.length) break;
      // Run tools, then continue the conversation
      msgs.push({
        role: "assistant",
        content: r.content || null,
        reasoning_content: r.reasoning || undefined,
        tool_calls: r.toolCalls.map((t) => ({ id: t.id, type: "function", function: { name: t.name, arguments: t.arguments } })),
      });
      for (const t of r.toolCalls) {
        const step: ToolStep = { id: t.id, name: t.name, args: t.arguments, status: "running" };
        steps.push(step);
        flush();
        try {
          if (isPcTool(t.name)) {
            let a: Record<string, unknown> = {};
            try {
              a = t.arguments ? JSON.parse(t.arguments) : {};
            } catch {
              /* empty */
            }
            const r = await runPcTool(t.name, a, ctrl.signal);
            step.result = (r.summary + "\n\n" + r.text).slice(0, 4000);
            step.image = r.image;
            step.status = r.denied ? "error" : "done";
            msgs.push({ role: "tool", tool_call_id: t.id, content: r.image ? [{ type: "text", text: r.text }, { type: "image_url", image_url: { url: r.image } }] : r.text });
          } else {
            const result = await runTool(t.name, t.arguments, sources, settings.webMaxResults);
            step.result = result.length > 4000 ? result.slice(0, 4000) + "…" : result;
            step.status = "done";
            msgs.push({ role: "tool", tool_call_id: t.id, content: result });
          }
        } catch (e) {
          step.result = String(e);
          step.status = "error";
          msgs.push({ role: "tool", tool_call_id: t.id, content: `Error: ${e}` });
        }
        flush();
      }
      if (round === (chat.pc ? 18 : 6)) delete body.tools; // force a final answer
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") {
      await db.messages.update(asst.id, { error: friendlyError(e) });
    }
  } finally {
    controllers.delete(chatId);
    setGen(chatId, false);
    if (timer) clearTimeout(timer);
    const ms = performance.now() - t0;
    const tps = finalTimings?.predicted_per_second ?? 0;
    await db.messages.update(asst.id, {
      content,
      reasoning,
      steps,
      sources,
      stats: {
        promptTokens: promptTokens || finalTimings?.prompt_n,
        tokens: totalTokens || finalTimings?.predicted_n,
        tps,
        promptTps: finalTimings?.prompt_per_second,
        ms,
        thinkMs: thinkEnd && reasoning ? thinkEnd - t0 : undefined,
      },
    });
    await db.chats.update(chatId, { updatedAt: Date.now() });
    useStore.getState().setTps(tps);
    if (useStore.getState().settings.autoRead && content) speak(content).catch(() => {});
  }
}

/** Send a new user message in a chat (creates the chat if needed). */
export async function sendMessage(
  chatId: string | null,
  text: string,
  extras: { images?: string[]; files?: Message["files"] } = {},
  parentOverride?: string | null,
  newChat: Partial<Pick<Chat, "web" | "pc" | "kbIds" | "thinking">> = {},
): Promise<string> {
  const st = useStore.getState();
  let chat = chatId ? await db.chats.get(chatId) : undefined;
  if (!chat) {
    const title = (text || extras.files?.[0]?.name || "New chat").replace(/\s+/g, " ").slice(0, 60);
    chat = {
      id: uid(),
      title,
      personaId: st.settings.defaultPersona,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      leafId: null,
      thinking: st.settings.thinking,
      // switches chosen before the first message must be saved BEFORE the AI starts
      ...newChat,
    };
    await db.chats.add(chat);
    st.setChatId(chat.id);
  }
  const all = await db.messages.where("chatId").equals(chat.id).toArray();
  const path = pathFrom(all, chat.leafId ?? null);
  const parentId = parentOverride !== undefined ? parentOverride : path.length ? path[path.length - 1].id : null;
  const msg: Message = {
    id: uid(),
    chatId: chat.id,
    parentId,
    role: "user",
    content: text,
    images: extras.images?.length ? extras.images : undefined,
    files: extras.files?.length ? extras.files : undefined,
    createdAt: Date.now(),
  };
  await db.messages.add(msg);
  await db.chats.update(chat.id, { leafId: msg.id, updatedAt: Date.now() });
  generate(chat.id, msg.id);
  return chat.id;
}

/** Continue an assistant message that was cut off. */
export async function continueMessage(chatId: string, msgId: string) {
  const m = await db.messages.get(msgId);
  if (!m || m.role !== "assistant") return;
  // Simple approach: ask to continue in a new branch-free turn
  await sendMessage(chatId, useStore.getState().settings.lang === "de" ? "Mach weiter." : "Continue.");
}
