import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api, onEvent, type InstanceInfo, type LocalModel, type SysStats } from "./api";
import type { Params } from "./db";
import { autoTune } from "./fit";
import { loadKdeTheme, type KdeTheme } from "./theme";

export interface ModelConfig {
  ctx: number;
  gpuLayers: string; // "auto" | number | "all"
  flashAttn: "auto" | "on" | "off";
  cacheK: string;
  cacheV: string;
  threads: number;
  mmproj: string | null | ""; // null = auto, "" = none
  spec: string; // "auto" = MTP when the model has it
  mmprojCpu: boolean;
  draftMax: number;
  ubatch: number;
  fitMargin: number; // MiB of VRAM llama.cpp keeps free
  mlock: boolean;
  extra: string;
  params?: Params;
}

export const defaultModelConfig = (): ModelConfig => ({
  ctx: 0, // 0 = automatic (see defaultCtxFor)
  gpuLayers: "auto",
  flashAttn: "on",
  cacheK: "auto",
  cacheV: "auto",
  threads: 0,
  mmproj: null,
  spec: "auto",
  mmprojCpu: true,
  draftMax: 0,
  ubatch: 0,
  fitMargin: 0, // 0 = use settings.vramReserve
  mlock: false,
  extra: "",
});

export interface Settings {
  lang: "en" | "de";
  theme: "nice" | "system"; // nice = NiceAI's own colors + font, system = your KDE colors + font
  motion: boolean; // animations on/off
  mode: "dark" | "light" | "system";
  accent: string;
  fontSize: number;
  compact: boolean;
  modelDirs: string[];
  downloadDir: string;
  defaultModel: string | null;
  qualityModel: string | null;
  vramReserve: number; // MiB of GPU memory left free for the browser, desktop, games
  fastModel: string | null;
  autoLoad: boolean;
  modelConfigs: Record<string, ModelConfig>;
  sampling: Params;
  thinking: boolean;
  thinkDepth: "low" | "medium" | "high";
  /** price used to show what a Code task would cost through a paid API (USD per million tokens) */
  apiPrice: { label: string; inPerM: number; outPerM: number; cachedPerM: number | null };
  /** Code agent helpers: off (default), on this PC (same model, fresh memory), or another PC's NiceAI/OpenAI-compatible API */
  subagents: { mode: "off" | "local" | "remote"; url: string; key: string };
  /** look for a new NiceAI version on GitHub at start and every 30 minutes */
  autoUpdateCheck: boolean;
  pcMode: "ask_all" | "ask_risky" | "auto";
  defaultPersona: string;
  apiHost: string;
  apiPort: number;
  apiKey: string;
  asrModel: string | null;
  ttsEngine: "espeak" | "neural";
  ttsModel: string | null;
  ttsSpeakerRef: string | null;
  ttsLang: string;
  autoRead: boolean;
  embedModel: string | null;
  webMaxResults: number;
  toolsEnabled: boolean;
  ragTopK: number;
  sendOnEnter: boolean;
  showStats: boolean;
}

export const defaultSettings: Settings = {
  lang: "en",
  theme: "nice",
  motion: true,
  mode: "system",
  accent: "system",
  fontSize: 14,
  compact: false,
  modelDirs: ["~/models"],
  downloadDir: "~/models",
  defaultModel: null,
  qualityModel: null,
  vramReserve: 1280,
  fastModel: null,
  autoLoad: true,
  modelConfigs: {},
  sampling: { temperature: 0.7, top_p: 0.8, top_k: 20, min_p: 0, repeat_penalty: 1.0, presence_penalty: 0, max_tokens: -1, seed: -1 },
  thinking: false,
  thinkDepth: "medium",
  // Qwen4 has no API price yet (2026-12-04): its predecessor Qwen3.6-35B-A3B on OpenRouter
  apiPrice: { label: "Qwen3.6-35B-A3B · OpenRouter", inPerM: 0.15, outPerM: 1.0, cachedPerM: null },
  subagents: { mode: "off", url: "", key: "" },
  autoUpdateCheck: true,
  pcMode: "ask_risky",
  defaultPersona: "p-assistant",
  apiHost: "127.0.0.1",
  apiPort: 8686,
  apiKey: "",
  asrModel: null,
  ttsEngine: "espeak",
  ttsModel: null,
  ttsSpeakerRef: null,
  ttsLang: "auto",
  autoRead: false,
  embedModel: null,
  webMaxResults: 5,
  toolsEnabled: true,
  ragTopK: 6,
  sendOnEnter: true,
  showStats: true,
};

export type EngineStatus = "off" | "loading" | "ready" | "error";

export interface EngineState {
  status: EngineStatus;
  model?: string;
  port?: number;
  nCtx?: number;
  vision?: boolean;
  /** reasoning_effort values the model's chat template accepts (empty = unknown) */
  efforts?: string[];
  audio?: boolean;
  error?: string;
  gpuLayers?: string;
  loadStarted?: number;
}

export interface DownloadState {
  id: string;
  name: string;
  url: string;
  dest: string;
  received: number;
  total: number;
  speed: number;
  status: "running" | "done" | "error" | "paused";
  error?: string;
}

export type Page = "chat" | "code" | "create" | "models" | "knowledge" | "settings";

export interface Toast {
  id: number;
  text: string;
  kind: "info" | "error" | "success";
}

interface State {
  settings: Settings;
  set: (p: Partial<Settings>) => void;
  setModelConfig: (path: string, cfg: Partial<ModelConfig>) => void;

  page: Page;
  setPage: (p: Page) => void;
  chatId: string | null;
  setChatId: (id: string | null) => void;
  sidebar: boolean;
  toggleSidebar: () => void;
  palette: boolean;
  setPalette: (v: boolean) => void;
  artifact: { code: string; lang: string } | null;
  setArtifact: (a: { code: string; lang: string } | null) => void;

  kde: KdeTheme | null;
  generating: Record<string, boolean>;
  setGenerating: (id: string, v: boolean) => void;

  engines: Record<string, EngineState>;
  logs: { role: string; line: string; t: number }[];
  stats: SysStats | null;
  statsHistory: { t: number; gpu: number; vram: number; ram: number; cpu: number }[];
  tps: number;
  liveTps: number;
  setTps: (v: number, live?: boolean) => void;

  localModels: LocalModel[];
  refreshModels: () => Promise<void>;
  downloads: Record<string, DownloadState>;
  startDownload: (name: string, url: string, dest: string) => Promise<void>;
  cancelDownload: (id: string) => Promise<void>;

  toasts: Toast[];
  toast: (text: string, kind?: Toast["kind"]) => void;

  loadModel: (path: string) => Promise<void>;
  unloadModel: () => Promise<void>;
  ensureAux: (role: "embed" | "asr" | "tts") => Promise<number>;
  baseUrl: (role?: string) => string | null;
}

const AUX_PORT: Record<string, number> = { embed: 9932, asr: 9933, tts: 9934 };

let toastId = 1;
let lastAutoRestart = 0;

async function waitHealthy(port: number, isAlive: () => boolean, timeoutMs = 600_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!isAlive()) throw new Error("engine stopped");
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("timeout waiting for engine");
}

export const useStore = create<State>()(
  persist(
    (set, get) => ({
      settings: defaultSettings,
      set: (p) => set((s) => ({ settings: { ...s.settings, ...p } })),
      setModelConfig: (path, cfg) =>
        set((s) => ({
          settings: {
            ...s.settings,
            modelConfigs: {
              ...s.settings.modelConfigs,
              [path]: { ...defaultModelConfig(), ...s.settings.modelConfigs[path], ...cfg },
            },
          },
        })),

      page: "chat",
      setPage: (page) => set({ page }),
      chatId: null,
      setChatId: (chatId) => set({ chatId, page: "chat" }),
      sidebar: true,
      toggleSidebar: () => set((s) => ({ sidebar: !s.sidebar })),
      palette: false,
      setPalette: (palette) => set({ palette }),
      artifact: null,
      setArtifact: (artifact) => set({ artifact }),

      kde: null,
      generating: {},
      setGenerating: (id, v) =>
        set((st) => {
          const g = { ...st.generating };
          if (v) g[id] = true;
          else delete g[id];
          return { generating: g };
        }),

      engines: {},
      logs: [],
      stats: null,
      statsHistory: [],
      tps: 0,
      liveTps: 0,
      setTps: (v, live) => set(live ? { liveTps: v } : { tps: v, liveTps: 0 }),

      localModels: [],
      refreshModels: async () => {
        const dirs = [...new Set([...get().settings.modelDirs, get().settings.downloadDir])];
        const localModels = await api.scanModels(dirs);
        set({ localModels });
      },
      downloads: {},
      startDownload: async (name, url, dest) => {
        const id = btoa(unescape(encodeURIComponent(dest))).replace(/[^a-zA-Z0-9]/g, "").slice(-40);
        set((s) => ({
          downloads: {
            ...s.downloads,
            [id]: { id, name, url, dest, received: s.downloads[id]?.received ?? 0, total: 0, speed: 0, status: "running" },
          },
        }));
        await api.downloadStart(id, url, dest);
      },
      cancelDownload: async (id) => {
        await api.downloadCancel(id);
      },

      toasts: [],
      toast: (text, kind = "info") => {
        const id = toastId++;
        set((s) => ({ toasts: [...s.toasts, { id, text, kind }] }));
        setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === "error" ? 7000 : 3500);
      },

      baseUrl: (role = "chat") => {
        const e = get().engines[role];
        if (!e || e.status !== "ready" || !e.port) return null;
        return `http://127.0.0.1:${e.port}`;
      },

      loadModel: async (path) => {
        const s = get().settings;
        const lm = get().localModels.find((m) => m.path === path);
        const saved = { ...defaultModelConfig(), ...s.modelConfigs[path] };
        const mmproj = saved.mmproj === null ? lm?.mmproj ?? null : saved.mmproj || null;
        const port = s.apiPort;
        const prevStatus = get().engines.chat?.status;
        set((st) => ({ engines: { ...st.engines, chat: { status: "loading", model: path, port, loadStarted: Date.now() } } }));
        try {
          // Stop any running chat model first so live free VRAM reflects the real budget for the MoE GPU cache.
          if (prevStatus === "ready" || prevStatus === "loading") {
            await api.engineStop("chat").catch(() => {});
            await new Promise((r) => setTimeout(r, 250));
          }
          const freshStats = await api.sysStats().catch(() => get().stats);
          const vramTotal = freshStats?.gpu?.mem_total ?? 0;
          const vramFree = freshStats?.gpu ? Math.max(0, freshStats.gpu.mem_total - freshStats.gpu.mem_used) : 0;
          const cpuThreads = freshStats?.cpu_threads ?? get().stats?.cpu_threads ?? 0;
          const reserve = saved.fitMargin || s.vramReserve || 1280;
          const forceMtp = saved.spec === "draft-mtp";
          const tune = autoTune(lm?.meta ?? null, lm?.size ?? 0, vramTotal, reserve, cpuThreads, {
            vramFree,
            targetCtx: saved.ctx || 0,
            forceMtp,
            mmprojOnGpu: !!mmproj && !saved.mmprojCpu,
            kvK: saved.cacheK,
            kvV: saved.cacheV,
          });
          const hasManualMoe = /(^|\s)(-cmoe|--cpu-moe|--moe-cache-mib)\b/.test(saved.extra);
          const useCpuMoe = tune.cpuMoe && saved.gpuLayers === "auto" && !hasManualMoe;
          const cfg = {
            ...saved,
            ctx: saved.ctx || tune.ctx,
            draftMax: saved.draftMax || tune.draft,
            cacheK: saved.cacheK === "auto" ? tune.kvK : saved.cacheK,
            cacheV: saved.cacheV === "auto" ? tune.kvV : saved.cacheV,
          };
          const spec =
            cfg.spec === "auto"
              ? useCpuMoe
                ? tune.spec
                : (lm?.meta?.nextn_layers || lm?.mtp) && cfg.draftMax > 0
                  ? "draft-mtp"
                  : "none"
              : cfg.spec;
          const isMtp = spec === "draft-mtp";
          const hasManualAff = /(^|\s)(-C|--cpu-mask|-Cr|--cpu-range|--poll)\b/.test(saved.extra);
          const hasManualBs = /(^|\s)(-bs|--backend-sampling)\b/.test(saved.extra);
          await api.engineStart({
            role: "chat",
            model: path,
            mmproj,
            port,
            host: s.apiHost,
            ctx: cfg.ctx,
            gpuLayers: cfg.gpuLayers,
            cpuMoe: useCpuMoe,
            moeCacheMib: useCpuMoe && tune.moeCacheMib > 0 ? tune.moeCacheMib : undefined,
            moeCacheCpuShare: useCpuMoe && tune.moeCacheCpuShare > 0 ? tune.moeCacheCpuShare : undefined,
            backendSampling: useCpuMoe && !isMtp && !hasManualBs,
            pinPhysicalCores: useCpuMoe && !cfg.threads && !hasManualAff,
            flashAttn: cfg.flashAttn,
            cacheK: cfg.cacheK,
            cacheV: cfg.cacheV,
            threads: cfg.threads || tune.threads,
            threadsBatch: cfg.threads ? 0 : tune.threadsBatch,
            cacheReuse: 256,
            parallel: 1,
            apiKey: s.apiKey || undefined,
            spec,
            // Quantize draft KV + shrink draft ubatch when MTP is enabled (saves up to ~2.4 GB VRAM)
            cacheKDraft: isMtp ? cfg.cacheK : undefined,
            cacheVDraft: isMtp ? cfg.cacheV : undefined,
            draftUbatch: isMtp ? 16 : undefined,
            // separate "mtp-*.gguf" draft head: only needed when the model file has no built-in MTP layer
            mtp: lm?.meta?.nextn_layers ? null : lm?.mtp ?? null,
            draftMax: isMtp ? cfg.draftMax : 0,
            mmprojCpu: cfg.mmprojCpu,
            // safety net: thinking may use at most ~45% of the memory, then the model must answer
            // thinking limit follows the chosen depth (Low ≈ 4 min, Medium ≈ 8 min, High ≈ 23 min at ~8 tok/s)
            reasoningBudget: Math.min({ low: 2048, medium: 4096, high: 12000 }[s.thinkDepth] ?? 4096, Math.floor(cfg.ctx * 0.45)),
            ubatch: cfg.ubatch || tune.ubatch || undefined,
            fitMargin: reserve,
            mlock: cfg.mlock,
            alias: lm?.file.replace(/\.gguf$/, "") ?? "local",
            extra: [
              ...cfg.extra.split(/\s+/).filter(Boolean),
              // faster CPU-side weights when explicitly selected (not combined with mlock or a manual -lm)
              ...(tune.loadMode && !cfg.mlock && !/(^|\s)(-lm|--load-mode)\s/.test(cfg.extra) ? ["-lm", tune.loadMode] : []),
            ],
          });
          await waitHealthy(port, () => get().engines.chat?.status === "loading" && get().engines.chat?.model === path);
          let nCtx = cfg.ctx;
          let vision = !!mmproj;
          let audio = false;
          let efforts: string[] = [];
          try {
            const headers: Record<string, string> = s.apiKey ? { Authorization: `Bearer ${s.apiKey}` } : {};
            const props = await (await fetch(`http://127.0.0.1:${port}/props`, { headers })).json();
            nCtx = props?.default_generation_settings?.n_ctx ?? nCtx;
            const m = String(props?.chat_template ?? "").match(/reasoning_effort\s+not\s+in\s*\(([^)]*)\)/);
            if (m) efforts = [...m[1].matchAll(/['"]([\w-]+)['"]/g)].map((x) => x[1]).filter((e) => e !== "off");
            if (props?.modalities) {
              vision = !!props.modalities.vision;
              audio = !!props.modalities.audio;
            }
          } catch {
            /* ignore */
          }
          set((st) => ({ engines: { ...st.engines, chat: { ...st.engines.chat, status: "ready", nCtx, vision, audio, efforts } } }));
          set((st) => ({ settings: { ...st.settings, defaultModel: path } }));
          get().toast(`${lm?.file ?? "Model"} ✓`, "success");
        } catch (e) {
          const msg = String(e);
          if (get().engines.chat?.model === path && get().engines.chat?.status !== "off") {
            const tail = get()
              .logs.filter((l) => l.role === "chat")
              .slice(-6)
              .map((l) => l.line)
              .join("\n");
            set((st) => ({ engines: { ...st.engines, chat: { ...st.engines.chat, status: "error", error: msg + (tail ? "\n" + tail : "") } } }));
            get().toast(msg, "error");
            await api.engineStop("chat").catch(() => {});
          }
        }
      },

      unloadModel: async () => {
        await api.engineStop("chat");
        set((st) => ({ engines: { ...st.engines, chat: { status: "off" } } }));
      },

      ensureAux: async (role) => {
        const e = get().engines[role];
        if (e?.status === "ready" && e.port) return e.port;
        const s = get().settings;
        const model = role === "embed" ? s.embedModel : role === "asr" ? s.asrModel : s.ttsModel;
        if (!model) throw new Error(`no ${role} model set`);
        const lm = get().localModels.find((m) => m.path === model);
        const port = AUX_PORT[role];
        if (e?.status === "loading") {
          await waitHealthy(port, () => get().engines[role]?.status === "loading");
          return port;
        }
        set((st) => ({ engines: { ...st.engines, [role]: { status: "loading", model, port, loadStarted: Date.now() } } }));
        try {
          await api.engineStart({
            role,
            model,
            mmproj: role === "embed" ? null : lm?.mmproj ?? null,
            port,
            ctx: role === "embed" ? 8192 : 4096,
            cpuOnly: true,
            embedding: role === "embed",
            threads: Math.max(2, Math.floor((get().stats?.cpu_threads ?? 8) / 2)),
          });
          await waitHealthy(port, () => get().engines[role]?.status === "loading", 180_000);
          set((st) => ({ engines: { ...st.engines, [role]: { ...st.engines[role], status: "ready" } } }));
          return port;
        } catch (err) {
          set((st) => ({ engines: { ...st.engines, [role]: { status: "error", error: String(err) } } }));
          throw err;
        }
      },
    }),
    {
      name: "niceai-settings",
      version: 8,
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as { settings?: Record<string, unknown> };
        if (version < 2 && p.settings) {
          // round 2: native KDE look replaces the purple glass look
          p.settings.theme = "native";
          p.settings.accent = "system";
          p.settings.mode = "system";
          p.settings.fontSize = 14;
          delete p.settings.motion;
        }
        if (version < 3 && p.settings) {
          // round 3: speed defaults (MTP auto, vision encoder on CPU)
          const cfgs = (p.settings.modelConfigs ?? {}) as Record<string, Record<string, unknown>>;
          for (const c of Object.values(cfgs)) {
            if (!c.spec || c.spec === "none") c.spec = "auto";
            if (c.mmprojCpu === undefined) c.mmprojCpu = true;
          }
        }
        if (version < 4 && p.settings) {
          // round 5: 0.4 GB margin crashed other apps (Zen) → per-model margins follow the global reserve
          const cfgs = (p.settings.modelConfigs ?? {}) as Record<string, Record<string, unknown>>;
          for (const c of Object.values(cfgs)) if (c.fitMargin === 384) c.fitMargin = 0;
        }
        if (version < 5 && p.settings) {
          // round 6: KV precision becomes automatic (Fast mode: 32k context with compact q4 cache)
          const cfgs = (p.settings.modelConfigs ?? {}) as Record<string, Record<string, unknown>>;
          for (const c of Object.values(cfgs)) {
            if (c.cacheK === "q8_0") c.cacheK = "auto";
            if (c.cacheV === "q8_0") c.cacheV = "auto";
            if (c.ctx === 16384) c.ctx = 0;
          }
        }
        if (version < 6 && p.settings && (p.settings.vramReserve as number) <= 512) {
          // round 12: 0.4 GB left crashed the engine AND plasmashell → Max speed now keeps 0.75 GB free
          p.settings.vramReserve = 768;
        }
        if (version < 7 && p.settings) {
          // redesign: one look with its own colors ("nice"); "system" = KDE colors. Old native/frosted are gone.
          p.settings.theme = "nice";
          p.settings.motion = true;
        }
        if (version < 8 && p.settings) {
          // 2026-12-04: the AI gets the GPU (no games alongside) → Max speed keeps 0.75 GB free (+5-10% on Qwen4)
          p.settings.vramReserve = 768;
        }
        return p as never;
      },
      partialize: (s) => ({ settings: s.settings, sidebar: s.sidebar, chatId: s.chatId }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<State>;
        return { ...current, ...p, settings: { ...defaultSettings, ...(p.settings ?? {}) } };
      },
    },
  ),
);

/** Wire backend events + stats polling. Call once. */
export async function initRuntime() {
  const st = useStore;
  const refreshKde = async () => {
    const kde = await loadKdeTheme();
    st.setState({ kde });
  };
  await refreshKde();
  window.addEventListener("focus", refreshKde);
  await onEvent<{ role: string; line: string }>("engine-log", (e) => {
    const { role, line } = e.payload;
    st.setState((s) => {
      const logs = s.logs.length > 1500 ? s.logs.slice(-1000) : s.logs.slice();
      logs.push({ role, line, t: Date.now() });
      const patch: Partial<State> = { logs };
      const m = line.match(/offloaded (\d+)\/(\d+) layers to GPU/);
      if (m && s.engines[role]) {
        patch.engines = { ...s.engines, [role]: { ...s.engines[role], gpuLayers: `${m[1]}/${m[2]}` } };
      }
      return patch;
    });
  });
  await onEvent<{ role: string; code: number | null }>("engine-exit", (e) => {
    const { role, code } = e.payload;
    st.setState((s) => {
      const cur = s.engines[role];
      if (!cur || cur.status === "off") return {};
      const tail = s.logs
        .filter((l) => l.role === role)
        .slice(-8)
        .map((l) => l.line)
        .join("\n");
      return {
        engines: {
          ...s.engines,
          [role]: { status: "error", model: cur.model, error: `Engine stopped (exit ${code ?? "signal"}).\n${tail}` },
        },
      };
    });
    if (role === "chat") {
      const g = st.getState();
      const de = g.settings.lang === "de";
      const model = g.engines.chat?.model;
      const now = Date.now();
      // Self-heal: most crashes here are "graphics memory full". Give other apps more room and restart once.
      if (model && now - lastAutoRestart > 120_000) {
        lastAutoRestart = now;
        if (g.settings.vramReserve < 1280) g.set({ vramReserve: 1280 });
        g.toast(
          de
            ? "Die KI-Engine ist abgestürzt (Grafikspeicher voll). Ich starte sie neu – mit mehr Platz für andere Apps („Normal“)."
            : "The AI engine crashed (graphics memory full). Restarting it with more room for other apps (\"Normal\").",
          "error",
        );
        setTimeout(() => useStore.getState().loadModel(model), 1500);
      } else {
        g.toast(de ? "Die KI-Engine ist wieder abgestürzt – siehe Modelle → Protokoll" : "Engine stopped unexpectedly again – see Models → Logs", "error");
      }
    }
  });
  await onEvent<{
    id: string;
    received: number;
    total: number;
    speed: number;
    done: boolean;
    error: string | null;
    cancelled: boolean;
  }>("download-progress", (e) => {
    const p = e.payload;
    st.setState((s) => {
      const d = s.downloads[p.id];
      if (!d) return {};
      let status: DownloadState["status"] = "running";
      if (p.error) status = "error";
      else if (p.cancelled) status = "paused";
      else if (p.done) status = "done";
      return {
        downloads: {
          ...s.downloads,
          [p.id]: {
            ...d,
            received: p.received || d.received,
            total: p.total || d.total,
            speed: p.speed,
            status,
            error: p.error ?? undefined,
          },
        },
      };
    });
    if (p.done && !p.cancelled) {
      st.getState().refreshModels();
      st.getState().toast(`Download finished ✓`, "success");
    }
    if (p.error) st.getState().toast(`Download failed: ${p.error}`, "error");
  });

  // Reconnect to instances that survived a webview reload.
  try {
    const list: InstanceInfo[] = await api.engineList();
    for (const i of list) {
      if (i.role === "image") {
        import("./create").then((m) => m.reconnectImage(i.model));
        continue;
      }
      st.setState((s) => ({ engines: { ...s.engines, [i.role]: { status: "loading", model: i.model, port: i.port } } }));
      waitHealthy(i.port, () => true, 600_000).then(async () => {
        let nCtx: number | undefined;
        let vision = false;
        try {
          const props = await (await fetch(`http://127.0.0.1:${i.port}/props`)).json();
          nCtx = props?.default_generation_settings?.n_ctx;
          vision = !!props?.modalities?.vision;
        } catch {
          /* ignore */
        }
        st.setState((s) => ({ engines: { ...s.engines, [i.role]: { ...s.engines[i.role], status: "ready", nCtx, vision } } }));
      });
    }
  } catch {
    /* ignore */
  }

  const poll = async () => {
    try {
      const stats = await api.sysStats();
      st.setState((s) => {
        const h = s.statsHistory.slice(-59);
        h.push({
          t: Date.now(),
          gpu: stats.gpu?.util ?? 0,
          vram: stats.gpu ? (stats.gpu.mem_used / stats.gpu.mem_total) * 100 : 0,
          ram: (stats.ram_used / stats.ram_total) * 100,
          cpu: stats.cpu,
        });
        return { stats, statsHistory: h };
      });
    } catch {
      /* ignore */
    }
  };
  poll();
  setInterval(poll, 2000);
}
