import type { GgufMeta, SysStats } from "./api";

export type Fit = "gpu" | "partial" | "nofit";

const KV_BYTES: Record<string, number> = { f32: 4, f16: 2, bf16: 2, q8_0: 1.0625, q5_1: 0.75, q5_0: 0.6875, q4_1: 0.625, q4_0: 0.5625, iq4_nl: 0.5625 };

/** Rough KV-cache size in bytes. */
export function kvBytes(meta: GgufMeta | null, ctx: number, cacheK = "f16", cacheV = "f16", fileSize = 0): number {
  if (!meta || !meta.block_count || !meta.head_count_kv) {
    // Unknown: assume ~ 0.08 MB per token per 10 GB of weights
    return ctx * 80_000 * Math.max(1, fileSize / 10e9);
  }
  const attnLayers = meta.full_attention_interval > 1 ? Math.ceil(meta.block_count / meta.full_attention_interval) : meta.block_count;
  const headDim = meta.embedding_length && meta.head_count ? meta.embedding_length / meta.head_count : 128;
  const kLen = meta.key_length || headDim;
  const vLen = meta.value_length || headDim;
  const perTok = attnLayers * meta.head_count_kv * (kLen * (KV_BYTES[cacheK] ?? 2) + vLen * (KV_BYTES[cacheV] ?? 2));
  return perTok * ctx;
}

export interface FitResult {
  fit: Fit;
  need: number;
  vramUsable: number;
  gpuShare: number; // 0..1 of weights on GPU
  estTps: number;
}

/**
 * Estimate whether a model fits.
 * ownVram = VRAM currently used by our own chat engine (freed when switching models).
 */
export function estimateFit(fileSize: number, meta: GgufMeta | null, ctx: number, stats: SysStats | null, ownVram = 0, cacheK = "q8_0", cacheV = "q8_0"): FitResult {
  const kv = kvBytes(meta, ctx, cacheK, cacheV, fileSize);
  const overhead = 0.7e9;
  const need = fileSize + kv + overhead;
  const gpu = stats?.gpu;
  const vramTotal = gpu?.mem_total ?? 0;
  const othersUsed = Math.max(0, (gpu?.mem_used ?? 0) - ownVram);
  const vramUsable = Math.max(0, vramTotal - othersUsed - 0.5e9);
  const ramAvail = (stats?.ram_available ?? 16e9) + ownVram * 0; // RAM
  let fit: Fit;
  let gpuShare = 0;
  if (vramTotal && need <= vramUsable) {
    fit = "gpu";
    gpuShare = 1;
  } else if (fileSize + kv <= vramUsable + ramAvail - 1.5e9) {
    fit = "partial";
    gpuShare = vramTotal ? Math.max(0, Math.min(1, (vramUsable - kv - overhead) / fileSize)) : 0;
  } else {
    fit = "nofit";
  }
  // Very rough speed guess for a dense model: memory-bandwidth bound.
  // GPU ~ 300 GB/s effective (RTX 3060 class), CPU ~ 35 GB/s (dual-channel DDR4).
  const activeBytes = meta?.expert_count ? fileSize * 0.15 : fileSize;
  const tGpu = (activeBytes * gpuShare) / 300e9;
  const tCpu = (activeBytes * (1 - gpuShare)) / 35e9;
  const estTps = fit === "nofit" ? 0 : 1 / Math.max(0.005, tGpu + tCpu);
  return { fit, need, vramUsable, gpuShare, estTps };
}

const QUANT_RE = /(IQ\d_[A-Z]+|IQ\d|Q\d_K_[A-Z]+|Q\d_K|Q\d_\d|Q\d|BF16|F16|F32|MXFP4|NVFP4|TQ\d_\d)/i;

export function quantOf(file: string): string {
  const m = file.replace(/\.gguf$/i, "").match(new RegExp(QUANT_RE.source + "(?!.*" + QUANT_RE.source + ")", "i"));
  return m ? m[1].toUpperCase() : "";
}

/** Bits per weight quality rank, used to pick a sensible recommended quant. */
export function quantBits(q: string): number {
  const u = q.toUpperCase();
  if (u.startsWith("F32")) return 32;
  if (u.startsWith("BF16") || u.startsWith("F16")) return 16;
  const m = u.match(/(\d)/);
  const base = m ? Number(m[1]) : 4;
  let extra = 0;
  if (u.includes("_XL") || u.includes("_L")) extra = 0.5;
  else if (u.includes("_M")) extra = 0.3;
  else if (u.includes("_XS") || u.includes("XXS")) extra = 0.1;
  else if (u.includes("_S")) extra = 0.15;
  return base + extra;
}

export interface QuantFile {
  path: string;
  size: number;
  quant: string;
}

/** Best file: largest that fully fits GPU (≥Q4 preferred); else best ~4-bit that fits GPU+RAM. */
export function recommend(files: QuantFile[], stats: SysStats | null, ctx = 16384, ownVram = 0): string | null {
  const llm = files.filter((f) => !/mmproj/i.test(f.path));
  const scored = llm.map((f) => ({ f, r: estimateFit(f.size, null, ctx, stats, ownVram), b: quantBits(f.quant) }));
  const full = scored.filter((s) => s.r.fit === "gpu" && s.b >= 3).sort((a, b) => b.f.size - a.f.size);
  if (full.length && full[0].b >= 4) return full[0].f.path;
  const partial = scored.filter((s) => s.r.fit !== "nofit" && s.b >= 4 && s.b < 5).sort((a, b) => a.f.size - b.f.size);
  // prefer IQ4_XS / Q4_K_M class: smallest real 4-bit keeps more on GPU
  const pick4 = partial.find((s) => /IQ4_XS|Q4_K_M|Q4_K_XL/i.test(s.f.quant)) ?? partial[0];
  if (pick4) return pick4.f.path;
  if (full.length) return full[0].f.path;
  const any = scored.filter((s) => s.r.fit !== "nofit").sort((a, b) => b.b - a.b || a.f.size - b.f.size);
  return any[0]?.f.path ?? null;
}

/** Context default: bigger when the KV cache is cheap (hybrid attention models). */
export function defaultCtxFor(meta: GgufMeta | null): number {
  if (!meta) return 16384;
  const max = meta.context_length || 32768;
  for (const c of [32768, 16384]) if (c <= max && kvBytes(meta, c, "q8_0", "q8_0") < 1.6e9) return c;
  return Math.min(8192, max);
}

/**
 * Measured on RTX 3060 12 GB (2026-11-08): a model that fits fully on the GPU is fastest with
 * 16k context + MTP 2 drafts (MTP needs the spare VRAM). A model that spills into RAM is
 * fastest with its normal context + MTP 1 draft.
 */
export function autoTune(
  meta: GgufMeta | null,
  size: number,
  vramTotal: number,
  reserveMiB = 1280,
  cpuThreads = 0,
): { ctx: number; draft: number; fitsGpu: boolean; kv: string; threads: number; loadMode: string } {
  const fitsGpu = vramTotal > 0 && size < vramTotal * 0.85;
  // MTP needs ~1 GB extra VRAM. Only use it when the user chose "max speed" (little room left for other apps).
  const maxSpeed = reserveMiB <= 900;
  if (fitsGpu) {
    // Max speed: 16k + q8 cache + MTP (uses nearly all VRAM). Normal: 32k with a compact q4 cache — same VRAM as 16k q8.
    if (maxSpeed && meta?.nextn_layers) return { ctx: Math.min(16384, meta.context_length || 16384), draft: 2, fitsGpu, kv: "q8_0", threads: 0, loadMode: "" };
    return { ctx: Math.min(32768, meta?.context_length || 32768), draft: 0, fitsGpu, kv: "q4_0", threads: 0, loadMode: "" };
  }
  // Spills into RAM. Measured (2026-11-08): a compact q4 cache keeps more weights on the GPU (+15%).
  // MTP only pays off when much of the model sits in RAM (IQ4_XS 14.4 GB: +2-5%); for a 12 GB file it costs ~20%.
  const heavySpill = vramTotal > 0 && size > vramTotal * 1.05;
  // Measured 2026-12-04, Qwen4-35B-A3B (MoE) on RTX 3060 12 GB + dual-channel DDR4 (35 GB/s):
  // - MTP 1 draft is best (2: about equal, 3-4: 20-30% slower, confidence cut-off --spec-draft-p-min: slower)
  // - threads = physical cores: +3%
  // - --load-mode none (lets llama.cpp repack the CPU-side weights): +3% writing and +25% prompt reading
  //   when the part in RAM is ~1-1.6x VRAM (Q3_K_XL). With more in RAM (Q4_K_XL) writing got slower, and with
  //   the model almost fully on the GPU (IQ2_XXS) it was 6-9% slower too.
  const moe = !!meta?.expert_count;
  const inRam = size - vramTotal;
  // Context: as big as stays cheap. Hybrid-attention models like Qwen4 need only ~0.8 GB of cache at 128k (q4_0).
  // Measured 2026-12-05 on Qwen4 Fast (idle PC): 128k ≈ 64k speed (−2% writing, −5% prompt reading);
  // 256k ≈ −12% → 128k default. A smaller -ub to save VRAM cost a third of prompt speed, so it stays default.
  const maxCtx = meta?.context_length || 32768;
  const ctx =
    maxCtx >= 131072 && kvBytes(meta, 131072, "q4_0", "q4_0", size) < 1.0e9
      ? 131072
      : maxCtx >= 65536 && kvBytes(meta, 65536, "q4_0", "q4_0", size) < 0.6e9
        ? 65536
        : Math.min(32768, maxCtx);
  return {
    ctx,
    draft: heavySpill && meta?.nextn_layers ? 1 : 0,
    fitsGpu,
    kv: "q4_0",
    threads: moe && cpuThreads > 0 ? Math.max(2, Math.floor(cpuThreads / 2)) : 0,
    loadMode: moe && inRam > vramTotal && inRam <= vramTotal * 1.6 ? "none" : "",
  };
}

/** Short, friendly model name: "Huihui-Qwen3.8-27B-abliterated-UD-IQ4_XS.gguf" → "Qwen3.8 27B" */
export function modelLabel(file?: string) {
  if (!file) return "Assistant";
  // "Huihui-Qwen3.8-27B-abliterated-UD-IQ4_XS.gguf" -> "Qwen3.8 27B"
  const m = file.match(/(qwen|llama|gemma|mistral|phi|deepseek|glm|granite|olmo|smollm)[\w.]*?[-_ ]?(\d+(?:\.\d+)?b)/i);
  if (m) return `${m[0].replace(/[-_]/g, " ").replace(/^(\w)/, (c) => c.toUpperCase())}`.replace(/(\d)b$/i, "$1B");
  return file.replace(/\.gguf$/i, "").split(/[-_]/).slice(0, 3).join(" ");
}
