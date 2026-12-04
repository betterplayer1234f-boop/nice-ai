/**
 * Image & video generation ("Create" page).
 * Runs stable-diffusion.cpp's sd-server as the "image" engine. The graphics card only has room
 * for one big model, so the chat model is unloaded while pictures/videos are made and comes back
 * automatically when you chat again.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api } from "./api";
import { db, uid, type Creation } from "./db";
import { useStore } from "./store";

export const SD_PORT = 9940;
const DIR = "~/models/create";

export type CreateKind = "image" | "video";
export type CreateModelId = "qwen-image" | "wan22" | "ltx25";

export interface GenParams {
  width: number;
  height: number;
  steps: number;
  cfg: number;
  seed: number; // -1 = random
  count: number; // images per run
  frames: number; // video length in frames
  fps: number;
  negative: string;
  strength: number; // how much a start picture may change (image → image)
}

export interface CreateModel {
  id: CreateModelId;
  kind: CreateKind;
  name: string;
  short: string;
  desc: string;
  descDe: string;
  files: string[]; // relative to ~/models/create
  args: (home: string) => string[];
  defaults: GenParams;
  sizes: { w: number; h: number; label: string }[];
  lengths?: { frames: number; label: string }[];
  sampler: string;
  sigmas?: number[];
  flowShift?: number;
  audio?: boolean;
  /** picture input: "edit" = change a picture by instruction, "start" = video starts from the picture */
  input: "edit" | "start";
  sizeGB: number;
}

const WAN_NEG =
  "色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走";

const p = (home: string, rel: string) => `${home}/models/create/${rel}`;

export const CREATE_MODELS: CreateModel[] = [
  {
    id: "qwen-image",
    kind: "image",
    name: "Qwen-Image 2.1 Turbo",
    short: "Qwen-Image",
    desc: "Fast, sharp pictures with good text in images. Uncensored text encoder. Can also edit a picture you give it.",
    descDe: "Schnelle, scharfe Bilder, kann auch Text im Bild. Ohne Zensur. Kann auch ein Bild nach deiner Anweisung ändern.",
    files: [
      "qwen-image/qwen-image-2.1-turbo-Q6_K.gguf",
      "qwen-image/Qwen-Image-2.1-Turbo-Uncensored-AD-Q4_K.gguf",
      "qwen-image/mmproj-Qwen-Image-2.1-Turbo-Uncensored-F16.gguf",
      "qwen-image/qwen_image_2.1_vae_bf16.safetensors",
    ],
    args: (h) => [
      "--diffusion-model", p(h, "qwen-image/qwen-image-2.1-turbo-Q6_K.gguf"),
      "--llm", p(h, "qwen-image/Qwen-Image-2.1-Turbo-Uncensored-AD-Q4_K.gguf"),
      "--llm_vision", p(h, "qwen-image/mmproj-Qwen-Image-2.1-Turbo-Uncensored-F16.gguf"),
      "--vae", p(h, "qwen-image/qwen_image_2.1_vae_bf16.safetensors"),
      "--offload-to-cpu",
      "--flash-attn", "on",
    ],
    defaults: { width: 1024, height: 1024, steps: 8, cfg: 1, seed: -1, count: 1, frames: 0, fps: 0, negative: "", strength: 0.75 },
    sizes: [
      { w: 1024, h: 1024, label: "1:1" },
      { w: 832, h: 1216, label: "2:3" },
      { w: 1216, h: 832, label: "3:2" },
      { w: 768, h: 1344, label: "9:16" },
      { w: 1344, h: 768, label: "16:9" },
    ],
    sampler: "euler",
    sigmas: [1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0],
    input: "edit",
    sizeGB: 13.5,
  },
  {
    id: "wan22",
    kind: "video",
    name: "Wan 2.2 5B",
    short: "Wan 2.2",
    desc: "Video from text or from a start picture. Reliable and fits your graphics card well. No sound.",
    descDe: "Video aus Text oder aus einem Startbild. Zuverlässig und passt gut auf deine Grafikkarte. Ohne Ton.",
    files: ["wan22/Wan2.2-TI2V-5B-Q6_K.gguf", "wan22/Wan2.2_VAE.safetensors", "wan22/umt5-xxl-encoder-Q5_K_M.gguf"],
    args: (h) => [
      "--diffusion-model", p(h, "wan22/Wan2.2-TI2V-5B-Q6_K.gguf"),
      "--vae", p(h, "wan22/Wan2.2_VAE.safetensors"),
      "--t5xxl", p(h, "wan22/umt5-xxl-encoder-Q5_K_M.gguf"),
      "--offload-to-cpu",
      "--flash-attn", "on",
      "--vae-tiling",
    ],
    defaults: { width: 832, height: 480, steps: 20, cfg: 5, seed: -1, count: 1, frames: 49, fps: 24, negative: WAN_NEG, strength: 1 },
    sizes: [
      { w: 832, h: 480, label: "16:9" },
      { w: 480, h: 832, label: "9:16" },
      { w: 640, h: 640, label: "1:1" },
      { w: 1280, h: 704, label: "HD" },
    ],
    lengths: [
      { frames: 33, label: "1.4 s" },
      { frames: 49, label: "2 s" },
      { frames: 81, label: "3.4 s" },
      { frames: 121, label: "5 s" },
    ],
    sampler: "euler",
    flowShift: 5,
    input: "start",
    sizeGB: 9.7,
  },
  {
    id: "ltx25",
    kind: "video",
    name: "LTX-2.5 uncensored",
    short: "LTX-2.5",
    desc: "Bigger video model with sound. Uncensored, distilled for few steps. Needs a lot of memory – slower to load.",
    descDe: "Größeres Video-Modell mit Ton. Ohne Zensur, braucht nur wenige Schritte. Braucht viel Speicher – lädt langsamer.",
    files: [
      "ltx25/ltx25_uncensored_v1.1-Q4_K_M.gguf",
      "ltx25/gemma4_12b_ltx25_uncensored-Q4_K_M.gguf",
      "ltx25/ltx-2.5-video-vae-conv-bf16.safetensors",
      "ltx25/ltx-2.5-audio-vae-bf16.safetensors",
    ],
    args: (h) => [
      "--diffusion-model", p(h, "ltx25/ltx25_uncensored_v1.1-Q4_K_M.gguf"),
      "--llm", p(h, "ltx25/gemma4_12b_ltx25_uncensored-Q4_K_M.gguf"),
      "--vae", p(h, "ltx25/ltx-2.5-video-vae-conv-bf16.safetensors"),
      "--audio-vae", p(h, "ltx25/ltx-2.5-audio-vae-bf16.safetensors"),
      "--offload-to-cpu",
      "--flash-attn", "on",
      "--vae-tiling",
      "--max-vram", "-1",
    ],
    defaults: { width: 768, height: 512, steps: 8, cfg: 1, seed: -1, count: 1, frames: 97, fps: 24, negative: "worst quality, low quality, blurry, distorted, artifacts", strength: 1 },
    sizes: [
      { w: 768, h: 512, label: "3:2" },
      { w: 512, h: 768, label: "2:3" },
      { w: 640, h: 640, label: "1:1" },
      { w: 1280, h: 704, label: "HD" },
    ],
    lengths: [
      { frames: 49, label: "2 s" },
      { frames: 97, label: "4 s" },
      { frames: 121, label: "5 s" },
      { frames: 193, label: "8 s" },
    ],
    sampler: "euler",
    audio: true,
    input: "start",
    sizeGB: 23,
  },
];

export const modelById = (id: string) => CREATE_MODELS.find((m) => m.id === id);

export interface JobState {
  id: string | null;
  modelId: CreateModelId;
  kind: CreateKind;
  phase: "engine" | "queued" | "running" | "saving";
  stage: string;
  completed: number | null;
  total: number | null;
  pass: number;
  elapsed: number;
  preview: string | null;
  started: number;
  prompt: string;
}

interface CreateState {
  modelId: CreateModelId;
  setModel: (id: CreateModelId) => void;
  params: Partial<Record<CreateModelId, GenParams>>;
  setParams: (id: CreateModelId, p: Partial<GenParams>) => void;
  prompt: string;
  setPrompt: (s: string) => void;
  outDir: string;
  setOutDir: (s: string) => void;
  loadedModel: CreateModelId | null; // which model the running engine has
  chatBefore: string | null; // chat model that was unloaded to make room
  job: JobState | null;
  installed: Record<string, boolean>;
  checkFiles: () => Promise<void>;
}

export const useCreate = create<CreateState>()(
  persist(
    (set) => ({
      modelId: "qwen-image",
      setModel: (modelId) => set({ modelId }),
      params: {},
      setParams: (id, p) =>
        set((s) => ({ params: { ...s.params, [id]: { ...(modelById(id)!.defaults), ...s.params[id], ...p } } })),
      prompt: "",
      setPrompt: (prompt) => set({ prompt }),
      outDir: "~/Pictures/NiceAI",
      setOutDir: (outDir) => set({ outDir }),
      loadedModel: null,
      chatBefore: null,
      job: null,
      installed: {},
      checkFiles: async () => {
        const out: Record<string, boolean> = {};
        for (const m of CREATE_MODELS) {
          const ok = await Promise.all(m.files.map((f) => api.exists(`${DIR}/${f}`).catch(() => false)));
          out[m.id] = ok.every(Boolean);
        }
        set({ installed: out });
      },
    }),
    {
      name: "niceai-create",
      partialize: (s) => ({ modelId: s.modelId, params: s.params, prompt: s.prompt, outDir: s.outDir, chatBefore: s.chatBefore }),
    },
  ),
);

export const paramsFor = (id: CreateModelId): GenParams => ({ ...modelById(id)!.defaults, ...useCreate.getState().params[id] });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const de = () => useStore.getState().settings.lang === "de";

function engineTail() {
  return useStore
    .getState()
    .logs.filter((l) => l.role === "image")
    .slice(-8)
    .map((l) => l.line)
    .join("\n");
}

function setEngine(patch: Partial<{ status: "off" | "loading" | "ready" | "error"; model: string; port: number; error: string; loadStarted: number }>) {
  useStore.setState((st) => ({ engines: { ...st.engines, image: { ...(st.engines.image ?? { status: "off" }), ...patch } as never } }));
}

/** Waits until sd-server reports the model as loaded. */
async function waitSdReady(timeoutMs = 900_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const e = useStore.getState().engines.image;
    if (!e || e.status === "off" || e.status === "error") throw new Error(e?.error || "engine stopped");
    let st: { state?: string; error?: string } | null = null;
    try {
      const r = await api.sdHttp(SD_PORT, "GET", "/sdcpp/v1/models/status");
      if (r.status === 200) st = JSON.parse(r.body);
    } catch {
      /* server not listening yet */
    }
    if (st?.state === "ready") return;
    if (st?.state === "error") throw new Error(st.error || "model failed to load");
    await sleep(700);
  }
  throw new Error("timeout waiting for the image engine");
}

/** Makes sure sd-server runs with `id`. Unloads the chat model first to free the graphics card. */
export async function ensureEngine(id: CreateModelId) {
  const cs = useCreate.getState();
  const st = useStore.getState();
  const eng = st.engines.image;
  if (eng?.status === "ready" && cs.loadedModel === id) return;
  const m = modelById(id)!;
  const info = await api.sdInfo();
  if (!info.installed) throw new Error(de() ? "Die Bild-Engine fehlt." : "The image engine is not installed.");

  // free the GPU: the chat model and the image model don't fit together
  const chat = st.engines.chat;
  if (chat && chat.status !== "off" && chat.model) {
    useCreate.setState({ chatBefore: chat.model });
    await st.unloadModel();
  }
  const home = await api.homeDir();
  useCreate.setState({ loadedModel: null });
  setEngine({ status: "loading", model: m.name, port: SD_PORT, error: undefined, loadStarted: Date.now() });
  try {
    await api.sdStart({ port: SD_PORT, model: m.name, args: m.args(home) });
    await waitSdReady();
    setEngine({ status: "ready" });
    useCreate.setState({ loadedModel: id });
  } catch (e) {
    const msg = String(e).replace(/^Error: /, "");
    setEngine({ status: "error", error: msg + "\n" + engineTail() });
    await api.engineStop("image").catch(() => {});
    throw new Error(msg);
  }
}

/** Stops the image engine and brings the chat model back. */
export async function stopEngine(reloadChat = true) {
  await api.engineStop("image").catch(() => {});
  setEngine({ status: "off", error: undefined });
  useCreate.setState({ loadedModel: null });
  const before = useCreate.getState().chatBefore;
  if (reloadChat && before) {
    useCreate.setState({ chatBefore: null });
    await useStore.getState().loadModel(before);
  }
}

/** Called by the chat before it sends: switch the GPU back to the chat model if needed. */
export async function backToChat(): Promise<boolean> {
  const st = useStore.getState();
  if (st.engines.chat?.status === "ready") return true;
  const img = st.engines.image;
  const before = useCreate.getState().chatBefore || st.settings.defaultModel;
  if (useCreate.getState().job) return false;
  if ((img && img.status !== "off") || (st.engines.chat?.status !== "loading" && before)) {
    if (img && img.status !== "off") await stopEngine(false);
    if (!before) return false;
    useCreate.setState({ chatBefore: null });
    st.toast(de() ? "Bild-Engine beendet – Chat-Modell wird geladen…" : "Image engine stopped – loading the chat model…", "info");
    await st.loadModel(before);
  }
  return useStore.getState().engines.chat?.status === "ready";
}

let cancelled = false;

export interface PicInput {
  path?: string; // file on disk (gallery item or picked file)
  dataUrl?: string; // dropped / pasted picture
  w?: number;
  h?: number;
}

export interface GenInput {
  prompt: string;
  image?: PicInput | null; // reference picture (edit) or start picture (video)
}

function stem(kind: CreateKind) {
  const d = new Date();
  const z = (n: number) => String(n).padStart(2, "0");
  return `${kind === "image" ? "img" : "vid"}-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

/** Runs one generation from start to finish and stores it in the gallery. */
export async function generateCreation(inp: GenInput): Promise<Creation | null> {
  const cs = useCreate.getState();
  if (cs.job) return null;
  const id = cs.modelId;
  const m = modelById(id)!;
  const prm = paramsFor(id);
  cancelled = false;
  const base: JobState = {
    id: null, modelId: id, kind: m.kind, phase: "engine", stage: "", completed: null, total: null, pass: 0, elapsed: 0, preview: null, started: Date.now(), prompt: inp.prompt,
  };
  useCreate.setState({ job: base });
  const setJob = (p: Partial<JobState>) => useCreate.setState((s) => (s.job ? { job: { ...s.job, ...p } } : {}));
  try {
    await ensureEngine(id);
    if (cancelled) throw new Error("cancelled");
    const img = inp.image?.dataUrl ?? (inp.image?.path ? await api.fileDataUrl(inp.image.path) : null);
    const sample: Record<string, unknown> = {
      sample_method: m.sampler,
      sample_steps: prm.steps,
      guidance: { txt_cfg: prm.cfg },
    };
    if (m.sigmas && prm.steps === m.defaults.steps) sample.custom_sigmas = m.sigmas;
    if (m.flowShift) sample.flow_shift = m.flowShift;
    const body: Record<string, unknown> = {
      prompt: inp.prompt,
      negative_prompt: prm.cfg > 1 ? prm.negative : "",
      width: prm.width,
      height: prm.height,
      seed: prm.seed,
      sample_params: sample,
      preview: "proj",
      preview_interval: 1,
    };
    let path = "/sdcpp/v1/img_gen";
    if (m.kind === "image") {
      body.batch_count = prm.count;
      body.output_format = "png";
      if (img) body.ref_images = [img];
    } else {
      path = "/sdcpp/v1/vid_gen";
      body.video_frames = prm.frames;
      body.fps = prm.fps;
      body.output_format = "webm";
      if (img) body.init_image = img;
    }
    const r = await api.sdHttp(SD_PORT, "POST", path, body);
    if (r.status !== 202 && r.status !== 200) {
      let msg = r.body;
      try {
        const j = JSON.parse(r.body);
        msg = j.error?.message ?? j.error ?? j.message ?? r.body;
      } catch {
        /* keep text */
      }
      throw new Error(`${r.status}: ${msg}`);
    }
    const jobId: string = JSON.parse(r.body).id;
    setJob({ id: jobId, phase: "queued" });

    // poll until finished
    let last: Record<string, unknown> = {};
    for (;;) {
      await sleep(650);
      const jr = await api.sdHttp(SD_PORT, "GET", `/sdcpp/v1/jobs/${encodeURIComponent(jobId)}`);
      if (jr.status !== 200) {
        if (useStore.getState().engines.image?.status !== "ready") throw new Error(de() ? "Die Bild-Engine ist abgestürzt." : "The image engine crashed.");
        continue;
      }
      last = JSON.parse(jr.body);
      const pr = (last.progress ?? {}) as { stage?: string; completed?: number | null; total?: number | null; pass?: number; elapsed_ms?: number };
      const pv = last.preview as { b64_json?: string } | null;
      setJob({
        phase: last.status === "queued" ? "queued" : "running",
        stage: pr.stage ?? "",
        completed: pr.completed ?? null,
        total: pr.total ?? null,
        pass: pr.pass ?? 0,
        elapsed: pr.elapsed_ms ?? 0,
        ...(pv?.b64_json ? { preview: "data:image/png;base64," + pv.b64_json } : {}),
      });
      if (["completed", "failed", "cancelled"].includes(String(last.status))) break;
    }
    if (last.status === "cancelled") throw new Error("cancelled");
    if (last.status === "failed") throw new Error((last.error as { message?: string })?.message ?? "generation failed");

    setJob({ phase: "saving" });
    const saved = await api.sdSave(SD_PORT, jobId, useCreate.getState().outDir, stem(m.kind));
    const c: Creation = {
      id: uid(),
      kind: m.kind,
      model: id,
      prompt: inp.prompt,
      negative: prm.cfg > 1 ? prm.negative : "",
      params: { ...prm, ...(saved.fps ? { fps: saved.fps } : {}), ...(saved.frames ? { frames: saved.frames } : {}) },
      paths: saved.paths,
      seeds: saved.seeds,
      input: inp.image?.path,
      ms: saved.elapsed_ms ?? Date.now() - base.started,
      createdAt: Date.now(),
    };
    await db.creations.put(c);
    return c;
  } catch (e) {
    const msg = String(e).replace(/^Error: /, "");
    if (msg !== "cancelled") useStore.getState().toast(msg, "error");
    else useStore.getState().toast(de() ? "Abgebrochen" : "Cancelled", "info");
    return null;
  } finally {
    useCreate.setState({ job: null });
  }
}

export async function cancelCreation() {
  cancelled = true;
  const j = useCreate.getState().job;
  if (j?.id) await api.sdHttp(SD_PORT, "POST", `/sdcpp/v1/jobs/${encodeURIComponent(j.id)}/cancel`).catch(() => {});
  else if (j?.phase === "engine") {
    await api.engineStop("image").catch(() => {});
    setEngine({ status: "off" });
  }
}

/** Asks the chat model (if it is loaded) to turn a short idea into a detailed prompt. */
export async function improvePrompt(text: string, kind: CreateKind): Promise<string | null> {
  const base = useStore.getState().baseUrl("chat");
  if (!base) return null;
  const sys =
    kind === "image"
      ? "You write prompts for an image generator. Turn the user's idea into one detailed English prompt (subject, setting, style, lighting, camera, colors). Keep any text that should appear in the image in quotes. Reply with the prompt only, no explanation, max 90 words."
      : "You write prompts for a video generator. Turn the user's idea into one detailed English prompt describing the scene, the motion over time, camera movement, lighting and sound. Reply with the prompt only, no explanation, max 110 words.";
  const res = await fetch(`${base}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      messages: [
        { role: "system", content: sys },
        { role: "user", content: text },
      ],
      temperature: 0.7,
      max_tokens: 400,
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!res.ok) return null;
  const j = await res.json();
  const out: string = j.choices?.[0]?.message?.content ?? "";
  return out.replace(/<think>[\s\S]*?<\/think>/g, "").trim().replace(/^"|"$/g, "") || null;
}

/** Blob URLs for generated files (cached). */
const urlCache = new Map<string, string>();
export async function fileUrl(path: string, mime?: string): Promise<string> {
  const hit = urlCache.get(path);
  if (hit) return hit;
  const buf = await api.readBinary(path);
  const type = mime ?? (path.endsWith(".webm") ? "video/webm" : path.endsWith(".webp") ? "image/webp" : "image/png");
  const u = URL.createObjectURL(new Blob([buf], { type }));
  urlCache.set(path, u);
  return u;
}
export function dropFileUrl(path: string) {
  const u = urlCache.get(path);
  if (u) URL.revokeObjectURL(u);
  urlCache.delete(path);
}

/** After a webview reload: the sd-server process is still running. */
export async function reconnectImage(modelName: string) {
  const m = CREATE_MODELS.find((x) => x.name === modelName);
  setEngine({ status: "loading", model: modelName, port: SD_PORT });
  try {
    await waitSdReady(600_000);
    setEngine({ status: "ready" });
    useCreate.setState({ loadedModel: m?.id ?? null });
  } catch (e) {
    setEngine({ status: "error", error: String(e) });
  }
}
