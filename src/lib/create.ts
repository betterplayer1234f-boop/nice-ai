/**
 * Image & video generation ("Create" page).
 * Runs stable-diffusion.cpp's sd-server as the "image" engine. Supports built-in presets,
 * auto-discovered local models in ~/models/create (and extra folders), and any custom
 * image or video model configured by the user.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api, type ScannedCreateModel } from "./api";
import { db, uid, type Creation } from "./db";
import { useStore } from "./store";

export const SD_PORT = 9940;
const DIR = "~/models/create";

export type CreateKind = "image" | "video";
export type CreateModelId = string;
export type CreateInputMode = "edit" | "img2img" | "start";

export const SD_SAMPLERS = [
  "euler",
  "euler_a",
  "heun",
  "dpm2",
  "dpm++2s_a",
  "dpm++2m",
  "dpm++2mv2",
  "ipndm",
  "ipndm_v",
  "lcm",
  "ddim_trailing",
  "tcd",
] as const;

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
  sampler?: string;
}

export interface CreateModel {
  id: CreateModelId;
  kind: CreateKind;
  source: "builtin" | "discovered" | "custom";
  name: string;
  short: string;
  desc: string;
  descDe: string;
  files: string[]; // relative to ~/models/create or absolute paths
  args: (home: string) => string[];
  defaults: GenParams;
  sizes: { w: number; h: number; label: string }[];
  lengths?: { frames: number; label: string }[];
  sampler: string;
  sigmas?: number[];
  flowShift?: number;
  audio?: boolean;
  /** picture input: "edit" = ref_images, "img2img" = init_image + strength, "start" = video init_image */
  input: CreateInputMode;
  sizeGB: number;
  custom?: CustomCreateModel;
  scanned?: ScannedCreateModel;
}

export interface CustomCreateModel {
  id: string;
  kind: CreateKind;
  name: string;
  desc?: string;
  mode: "full" | "split"; // full = -m, split = --diffusion-model
  modelPath: string;
  highNoisePath?: string;
  vaePath?: string;
  audioVaePath?: string;
  llmPath?: string;
  llmVisionPath?: string;
  t5xxlPath?: string;
  clipLPath?: string;
  clipGPath?: string;
  clipVisionPath?: string;
  motionModulePath?: string;
  embeddingsConnectorsPath?: string;
  sampler: string;
  flowShift?: number;
  input: CreateInputMode;
  offloadToCpu?: boolean;
  flashAttn?: boolean;
  vaeTiling?: boolean;
  extraArgs?: string;
  defaults: Partial<GenParams>;
  audio?: boolean;
}

const WAN_NEG =
  "色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画作，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的手部，画得不好的脸部，畸形的，毁容的，形态畸形的肢体，手指融合，静止不动的画面，杂乱的背景，三条腿，背景人很多，倒着走";

const DEFAULT_IMAGE_SIZES = [
  { w: 1024, h: 1024, label: "1:1" },
  { w: 832, h: 1216, label: "2:3" },
  { w: 1216, h: 832, label: "3:2" },
  { w: 768, h: 1344, label: "9:16" },
  { w: 1344, h: 768, label: "16:9" },
  { w: 512, h: 512, label: "512" },
];

const DEFAULT_VIDEO_SIZES = [
  { w: 832, h: 480, label: "16:9" },
  { w: 480, h: 832, label: "9:16" },
  { w: 640, h: 640, label: "1:1" },
  { w: 1280, h: 704, label: "HD" },
];

const DEFAULT_VIDEO_LENGTHS = [
  { frames: 33, label: "1.4 s" },
  { frames: 49, label: "2 s" },
  { frames: 81, label: "3.4 s" },
  { frames: 121, label: "5 s" },
];

export const defaultGenParams = (kind: CreateKind): GenParams =>
  kind === "video"
    ? { width: 832, height: 480, steps: 20, cfg: 5, seed: -1, count: 1, frames: 49, fps: 24, negative: "", strength: 1, sampler: "euler" }
    : { width: 1024, height: 1024, steps: 20, cfg: 4, seed: -1, count: 1, frames: 0, fps: 0, negative: "", strength: 0.75, sampler: "euler" };

const p = (home: string, rel: string) => `${home}/models/create/${rel}`;

const expandPath = (home: string, raw: string) => (raw.startsWith("~/") ? `${home}/${raw.slice(2)}` : raw);

function splitArgs(raw?: string): string[] {
  if (!raw?.trim()) return [];
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

export const CREATE_MODELS: CreateModel[] = [
  {
    id: "qwen-image",
    kind: "image",
    source: "builtin",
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
    defaults: { width: 1024, height: 1024, steps: 8, cfg: 1, seed: -1, count: 1, frames: 0, fps: 0, negative: "", strength: 0.75, sampler: "euler" },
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
    source: "builtin",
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
    defaults: { width: 832, height: 480, steps: 20, cfg: 5, seed: -1, count: 1, frames: 49, fps: 24, negative: WAN_NEG, strength: 1, sampler: "euler" },
    sizes: DEFAULT_VIDEO_SIZES,
    lengths: DEFAULT_VIDEO_LENGTHS,
    sampler: "euler",
    flowShift: 5,
    input: "start",
    sizeGB: 9.7,
  },
  {
    id: "ltx25",
    kind: "video",
    source: "builtin",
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
    defaults: { width: 768, height: 512, steps: 8, cfg: 1, seed: -1, count: 1, frames: 97, fps: 24, negative: "worst quality, low quality, blurry, distorted, artifacts", strength: 1, sampler: "euler" },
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

function buildModelArgs(
  h: string,
  c: {
    mode: "full" | "split";
    modelPath: string;
    highNoisePath?: string | null;
    vaePath?: string | null;
    audioVaePath?: string | null;
    llmPath?: string | null;
    llmVisionPath?: string | null;
    t5xxlPath?: string | null;
    clipLPath?: string | null;
    clipGPath?: string | null;
    clipVisionPath?: string | null;
    motionModulePath?: string | null;
    embeddingsConnectorsPath?: string | null;
    offloadToCpu?: boolean;
    flashAttn?: boolean;
    vaeTiling?: boolean;
    extraArgs?: string;
  },
): string[] {
  const args: string[] = [];
  const add = (flag: string, val?: string | null) => {
    if (val?.trim()) args.push(flag, expandPath(h, val.trim()));
  };
  add(c.mode === "split" ? "--diffusion-model" : "-m", c.modelPath);
  add("--high-noise-diffusion-model", c.highNoisePath);
  add("--vae", c.vaePath);
  add("--audio-vae", c.audioVaePath);
  add("--llm", c.llmPath);
  add("--llm_vision", c.llmVisionPath);
  add("--t5xxl", c.t5xxlPath);
  add("--clip_l", c.clipLPath);
  add("--clip_g", c.clipGPath);
  add("--clip_vision", c.clipVisionPath);
  add("--motion-module", c.motionModulePath);
  add("--embeddings-connectors", c.embeddingsConnectorsPath);
  if (c.offloadToCpu !== false) args.push("--offload-to-cpu");
  if (c.flashAttn !== false) args.push("--flash-attn", "on");
  if (c.vaeTiling) args.push("--vae-tiling");
  args.push(...splitArgs(c.extraArgs));
  return args;
}

function fromCustomModel(c: CustomCreateModel): CreateModel {
  const base = defaultGenParams(c.kind);
  const files = [
    c.modelPath,
    c.highNoisePath,
    c.vaePath,
    c.audioVaePath,
    c.llmPath,
    c.llmVisionPath,
    c.t5xxlPath,
    c.clipLPath,
    c.clipGPath,
    c.clipVisionPath,
    c.motionModulePath,
    c.embeddingsConnectorsPath,
  ].filter((x): x is string => !!x?.trim());
  const desc = c.desc?.trim() || `${c.mode === "split" ? "Split diffusion model" : "Full checkpoint"} · ${c.modelPath.split("/").pop()}`;
  return {
    id: c.id,
    kind: c.kind,
    source: "custom",
    name: c.name,
    short: c.name,
    desc,
    descDe: desc,
    files,
    args: (h) => buildModelArgs(h, c),
    defaults: { ...base, ...c.defaults, sampler: c.defaults.sampler || c.sampler || base.sampler },
    sizes: c.kind === "video" ? DEFAULT_VIDEO_SIZES : DEFAULT_IMAGE_SIZES,
    lengths: c.kind === "video" ? DEFAULT_VIDEO_LENGTHS : undefined,
    sampler: c.sampler || "euler",
    flowShift: c.flowShift,
    audio: c.audio ?? !!c.audioVaePath?.trim(),
    input: c.input || (c.kind === "video" ? "start" : "img2img"),
    sizeGB: 0,
    custom: c,
  };
}

function fromScannedModel(s: ScannedCreateModel): CreateModel {
  const kind: CreateKind = s.kind === "video" ? "video" : "image";
  const low = s.name.toLowerCase();
  const isTurbo = low.includes("turbo") || low.includes("schnell") || low.includes("lightning") || low.includes("lcm") || low.includes("distill");
  const isFlux = low.includes("flux") || low.includes("chroma") || low.includes("z-image") || low.includes("z image");
  const isSd15 = low.includes("sd15") || low.includes("sd1.5") || low.includes("sd 1.5") || low.includes("v1-5");
  const base = defaultGenParams(kind);
  const defaults: GenParams =
    kind === "video"
      ? { ...base, steps: isTurbo ? 8 : 20, cfg: isTurbo ? 1 : 5 }
      : {
          ...base,
          width: isSd15 ? 512 : 1024,
          height: isSd15 ? 512 : 1024,
          steps: isTurbo ? 4 : isFlux ? 20 : 24,
          cfg: isTurbo || isFlux ? 1 : 5,
        };
  const files = [
    s.modelPath,
    s.highNoisePath,
    s.vaePath,
    s.audioVaePath,
    s.llmPath,
    s.llmVisionPath,
    s.t5xxlPath,
    s.clipLPath,
    s.clipGPath,
    s.clipVisionPath,
    s.motionModulePath,
    s.embeddingsConnectorsPath,
  ].filter((x): x is string => !!x);
  const parts: string[] = [s.mode === "split" ? "Split model" : "Checkpoint"];
  if (s.vaePath) parts.push("VAE");
  if (s.t5xxlPath) parts.push("T5");
  if (s.llmPath) parts.push("LLM");
  if (s.clipLPath || s.clipGPath) parts.push("CLIP");
  if (s.audioVaePath) parts.push("Audio");
  const desc = parts.join(" · ");
  return {
    id: s.id,
    kind,
    source: "discovered",
    name: s.name,
    short: s.name,
    desc,
    descDe: desc,
    files,
    args: (h) =>
      buildModelArgs(h, {
        ...s,
        offloadToCpu: true,
        flashAttn: true,
        vaeTiling: kind === "video",
      }),
    defaults,
    sizes: kind === "video" ? DEFAULT_VIDEO_SIZES : DEFAULT_IMAGE_SIZES,
    lengths: kind === "video" ? DEFAULT_VIDEO_LENGTHS : undefined,
    sampler: "euler",
    flowShift: low.includes("wan") ? 5 : undefined,
    audio: s.audio,
    input: kind === "video" ? "start" : s.llmVisionPath ? "edit" : "img2img",
    sizeGB: Math.round((s.sizeBytes / 1e9) * 10) / 10,
    scanned: s,
  };
}

export function scannedToCustom(s: ScannedCreateModel): CustomCreateModel {
  const m = fromScannedModel(s);
  return {
    id: `custom-${uid()}`,
    kind: m.kind,
    name: s.name,
    mode: s.mode,
    modelPath: s.modelPath,
    highNoisePath: s.highNoisePath ?? undefined,
    vaePath: s.vaePath ?? undefined,
    audioVaePath: s.audioVaePath ?? undefined,
    llmPath: s.llmPath ?? undefined,
    llmVisionPath: s.llmVisionPath ?? undefined,
    t5xxlPath: s.t5xxlPath ?? undefined,
    clipLPath: s.clipLPath ?? undefined,
    clipGPath: s.clipGPath ?? undefined,
    clipVisionPath: s.clipVisionPath ?? undefined,
    motionModulePath: s.motionModulePath ?? undefined,
    embeddingsConnectorsPath: s.embeddingsConnectorsPath ?? undefined,
    sampler: m.sampler,
    flowShift: m.flowShift,
    input: m.input,
    offloadToCpu: true,
    flashAttn: true,
    vaeTiling: m.kind === "video",
    extraArgs: "",
    defaults: m.defaults,
    audio: m.audio,
  };
}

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
  modelDirs: string[];
  setModelDirs: (dirs: string[]) => void;
  customModels: CustomCreateModel[];
  addCustomModel: (m: CustomCreateModel) => void;
  updateCustomModel: (id: string, m: CustomCreateModel) => void;
  deleteCustomModel: (id: string) => void;
  discoveredModels: ScannedCreateModel[];
  loadedModel: CreateModelId | null; // which model the running engine has
  chatBefore: string | null; // chat model that was unloaded to make room
  job: JobState | null;
  installed: Record<string, boolean>;
  checkFiles: () => Promise<void>;
}

export const useCreate = create<CreateState>()(
  persist(
    (set, get) => ({
      modelId: "qwen-image",
      setModel: (modelId) => set({ modelId }),
      params: {},
      setParams: (id, p) =>
        set((s) => {
          const m = modelById(id);
          const base = m?.defaults ?? defaultGenParams("image");
          return { params: { ...s.params, [id]: { ...base, ...s.params[id], ...p } } };
        }),
      prompt: "",
      setPrompt: (prompt) => set({ prompt }),
      outDir: "~/Pictures/NiceAI",
      setOutDir: (outDir) => set({ outDir }),
      modelDirs: [DIR],
      setModelDirs: (modelDirs) => {
        set({ modelDirs: modelDirs.length ? modelDirs : [DIR] });
        get().checkFiles();
      },
      customModels: [],
      addCustomModel: (m) => {
        set((s) => ({ customModels: [...s.customModels, m], modelId: m.id }));
        get().checkFiles();
      },
      updateCustomModel: (id, m) => {
        set((s) => ({ customModels: s.customModels.map((x) => (x.id === id ? m : x)) }));
        get().checkFiles();
      },
      deleteCustomModel: (id) => {
        set((s) => {
          const customModels = s.customModels.filter((x) => x.id !== id);
          const modelId = s.modelId === id ? CREATE_MODELS[0].id : s.modelId;
          return { customModels, modelId };
        });
      },
      discoveredModels: [],
      loadedModel: null,
      chatBefore: null,
      job: null,
      installed: {},
      checkFiles: async () => {
        const dirs = get().modelDirs?.length ? get().modelDirs : [DIR];
        const scanned = await api.sdScanModels(dirs).catch(() => [] as ScannedCreateModel[]);
        const out: Record<string, boolean> = {};
        for (const m of CREATE_MODELS) {
          const ok = await Promise.all(m.files.map((f) => api.exists(`${DIR}/${f}`).catch(() => false)));
          out[m.id] = ok.every(Boolean);
        }
        for (const c of get().customModels) {
          const cm = fromCustomModel(c);
          const ok = await Promise.all(cm.files.map((f) => api.exists(f).catch(() => false)));
          out[c.id] = cm.files.length > 0 && ok.every(Boolean);
        }
        for (const s of scanned) {
          out[s.id] = true;
        }
        set({ discoveredModels: scanned, installed: out });
      },
    }),
    {
      name: "niceai-create",
      partialize: (s) => ({
        modelId: s.modelId,
        params: s.params,
        prompt: s.prompt,
        outDir: s.outDir,
        chatBefore: s.chatBefore,
        customModels: s.customModels,
        modelDirs: s.modelDirs,
      }),
    },
  ),
);

/** All available create models: built-in presets + user custom models + auto-discovered local models. */
export function allCreateModels(
  customModels = useCreate.getState().customModels,
  discoveredModels = useCreate.getState().discoveredModels,
): CreateModel[] {
  const custom = customModels.map(fromCustomModel);
  const coveredFiles = new Set<string>();
  for (const m of CREATE_MODELS) {
    for (const f of m.files) coveredFiles.add(f.split("/").pop()!.toLowerCase());
  }
  for (const c of customModels) {
    coveredFiles.add(c.modelPath.trim().toLowerCase());
    coveredFiles.add(c.modelPath.trim().split("/").pop()!.toLowerCase());
  }
  const discovered = discoveredModels
    .filter((s) => !coveredFiles.has(s.modelPath.toLowerCase()) && !coveredFiles.has(s.modelPath.split("/").pop()!.toLowerCase()))
    .map(fromScannedModel);
  return [...CREATE_MODELS, ...custom, ...discovered];
}

export const modelById = (id: string): CreateModel | undefined => allCreateModels().find((m) => m.id === id);

export const paramsFor = (id: CreateModelId): GenParams => {
  const m = modelById(id) ?? CREATE_MODELS[0];
  return { ...m.defaults, ...useCreate.getState().params[id] };
};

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
  const m = modelById(id);
  if (!m) throw new Error(de() ? "Modell nicht gefunden." : "Model not found.");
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
  image?: PicInput | null; // reference picture (edit / img2img) or start picture (video)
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
  const m = modelById(id);
  if (!m) {
    useStore.getState().toast(de() ? "Modell nicht gefunden." : "Model not found.", "error");
    return null;
  }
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
      sample_method: prm.sampler || m.sampler,
      sample_steps: prm.steps,
      guidance: { txt_cfg: prm.cfg },
    };
    if (m.sigmas && prm.steps === m.defaults.steps && (!prm.sampler || prm.sampler === m.sampler)) sample.custom_sigmas = m.sigmas;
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
      if (img) {
        if (m.input === "edit") body.ref_images = [img];
        else {
          body.init_image = img;
          body.strength = prm.strength ?? 0.75;
        }
      }
    } else {
      path = "/sdcpp/v1/vid_gen";
      body.video_frames = prm.frames || 49;
      body.fps = prm.fps || 24;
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
  const m = allCreateModels().find((x) => x.name === modelName);
  setEngine({ status: "loading", model: modelName, port: SD_PORT });
  try {
    await waitSdReady(600_000);
    setEngine({ status: "ready" });
    useCreate.setState({ loadedModel: m?.id ?? null });
  } catch (e) {
    setEngine({ status: "error", error: String(e) });
  }
}
