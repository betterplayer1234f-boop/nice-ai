import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface GgufMeta {
  arch: string;
  name: string;
  block_count: number;
  context_length: number;
  embedding_length: number;
  head_count: number;
  head_count_kv: number;
  key_length: number;
  value_length: number;
  full_attention_interval: number;
  expert_count: number;
  nextn_layers: number;
  file_type: number;
  size_label: string;
  has_chat_template: boolean;
  pooling: boolean;
}

export interface LocalModel {
  path: string;
  file: string;
  dir: string;
  size: number;
  modified: number;
  kind: "llm" | "mmproj" | "mtp" | "embed" | "asr" | "tts";
  mmproj: string | null;
  mtp: string | null;
  meta: GgufMeta | null;
}

export interface SysStats {
  gpu: { name: string; util: number; mem_used: number; mem_total: number; temp: number; power: number } | null;
  ram_total: number;
  ram_used: number;
  ram_available: number;
  swap_total: number;
  swap_used: number;
  cpu: number;
  cpu_threads: number;
  cpu_name: string;
}

export interface InstanceInfo {
  role: string;
  port: number;
  model: string;
  pid: number;
  started: number;
  host: string;
}

export interface StartOpts {
  role: string;
  model: string;
  mmproj?: string | null;
  port: number;
  host?: string;
  ctx?: number;
  gpuLayers?: string;
  flashAttn?: string;
  cacheK?: string;
  cacheV?: string;
  threads?: number;
  threadsBatch?: number;
  cacheReuse?: number;
  parallel?: number;
  apiKey?: string;
  cpuOnly?: boolean;
  cpuMoe?: boolean;
  moeCacheMib?: number;
  moeCacheCpuShare?: number;
  backendSampling?: boolean;
  pinPhysicalCores?: boolean;
  embedding?: boolean;
  spec?: string;
  cacheKDraft?: string;
  cacheVDraft?: string;
  draftUbatch?: number;
  mtp?: string | null;
  alias?: string;
  fitMargin?: number;
  mlock?: boolean;
  mmprojCpu?: boolean;
  reasoningBudget?: number;
  draftMax?: number;
  ubatch?: number;
  extra?: string[];
}

export interface SdSaved {
  paths: string[];
  seeds: (number | null)[];
  fps: number | null;
  frames: number | null;
  elapsed_ms: number | null;
}

export interface ScannedCreateModel {
  id: string;
  name: string;
  kind: "image" | "video";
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
  sizeBytes: number;
  audio: boolean;
  dir: string;
}

export const api = {
  sdInfo: () => invoke<{ dir: string; installed: boolean }>("sd_info"),
  sdStart: (opts: { port: number; model: string; args: string[] }) => invoke<InstanceInfo>("sd_start", { opts }),
  sdScanModels: (dirs: string[]) => invoke<ScannedCreateModel[]>("sd_scan_models", { dirs }),
  sdHttp: (port: number, method: "GET" | "POST", path: string, body?: unknown) =>
    invoke<{ status: number; body: string }>("sd_http", { port, method, path, body: body === undefined ? null : JSON.stringify(body) }),
  sdSave: (port: number, jobId: string, outDir: string, stem: string) => invoke<SdSaved>("sd_save", { port, jobId, outDir, stem }),
  fileDataUrl: (path: string) => invoke<string>("file_data_url", { path }),
  deleteOutput: (path: string, outDir: string) => invoke<void>("delete_output", { path, outDir }),
  clipboardWrite: (text: string) => invoke<void>("clipboard_write", { text }),
  clipboardRead: () => invoke<string>("clipboard_read"),
  engineInfo: () => invoke<{ dir: string; server: string; installed: boolean; data_dir: string }>("engine_info"),
  engineStart: (opts: StartOpts) => invoke<InstanceInfo>("engine_start", { opts }),
  engineStop: (role: string) => invoke<boolean>("engine_stop", { role }),
  engineList: () => invoke<InstanceInfo[]>("engine_list"),
  sysStats: () => invoke<SysStats>("sys_stats"),
  scanModels: (dirs: string[]) => invoke<LocalModel[]>("scan_models", { dirs }),
  deleteModel: (path: string) => invoke<void>("delete_model", { path }),
  downloadStart: (id: string, url: string, dest: string) => invoke<void>("download_start", { id, url, dest }),
  downloadCancel: (id: string) => invoke<boolean>("download_cancel", { id }),
  httpGetText: (url: string) => invoke<string>("http_get_text", { url }),
  webSearch: (query: string, max?: number) =>
    invoke<{ title: string; url: string; snippet: string }[]>("web_search", { query, max }),
  fetchPage: (url: string, maxChars?: number) =>
    invoke<{ title: string; text: string; url: string }>("fetch_page", { url, maxChars }),
  homeDir: () => invoke<string>("home_dir"),
  writeText: (path: string, contents: string) => invoke<void>("write_text_file", { path, contents }),
  writeBinary: (path: string, data: number[]) => invoke<void>("write_binary_file", { path, data }),
  readText: (path: string) => invoke<string>("read_text_file", { path }),
  readBinary: (path: string) => invoke<ArrayBuffer>("read_binary_file", { path }),
  exists: (path: string) => invoke<boolean>("path_exists", { path }),
  diskFree: (path: string) => invoke<number>("disk_free", { path }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  recStart: () => invoke<void>("rec_start"),
  recStop: () => invoke<ArrayBuffer>("rec_stop"),
  recCancel: () => invoke<void>("rec_cancel"),
  playAudio: (data: Uint8Array) => invoke<void>("play_audio", { data: Array.from(data) }),
  audioPlaying: () => invoke<boolean>("audio_playing"),
  stopAudio: () => invoke<void>("stop_audio"),
  espeakWav: (text: string, lang: string, speed?: number) => invoke<ArrayBuffer>("espeak_wav", { text, lang, speed }),
};

export const onEvent = listen;

export const fmtBytes = (b: number, digits = 1) => {
  if (!b) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / 1024 ** i).toFixed(i >= 3 ? digits : 0)} ${u[i]}`;
};

export const fmtGB = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

export function toBase64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(s);
}
