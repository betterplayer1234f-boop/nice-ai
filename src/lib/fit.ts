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

export interface AutoTuneResult {
  ctx: number;
  draft: number;
  fitsGpu: boolean;
  kv: string;
  kvK: string;
  kvV: string;
  threads: number;
  threadsBatch: number;
  loadMode: string;
  cpuMoe: boolean;
  moeCacheMib: number;
  moeCacheCpuShare: number;
  ubatch: number;
  spec: string;
}

export interface AutoTuneOpts {
  /** Live free VRAM in bytes (after unloading any previous chat model). 0 = estimate from vramTotal. */
  vramFree?: number;
  /** Explicit user-selected context length (0 = auto-pick optimal). */
  targetCtx?: number;
  /** User explicitly forced MTP speculative decoding. */
  forceMtp?: boolean;
  /** Vision projector is enabled and offloaded to GPU (needs ~0.9 GB VRAM). */
  mmprojOnGpu?: boolean;
  /** User-selected K/V cache precision (when not "auto"). */
  kvK?: string;
  kvV?: string;
}

/**
 * VRAM-aware auto-tuning for maximum context window (up to 512k) with minimal tok/s sacrifice:
 * - For MoE models that spill VRAM (e.g. Qwen4-35B-A3B on 12 GB GPUs): keeps 100% of attention,
 *   recurrent layers, shared experts, embeddings, and fused top-k on GPU (-ngl 99 -cmoe), keeps
 *   cold experts in RAM, and turns all remaining VRAM into a dynamic GPU expert cache
 *   (--moe-cache-mib). Disables built-in MTP by default so that ~1.5-2 GB goes directly into
 *   the expert cache (benchmarked 2.8x-7x faster than static layer offload, up to 512k context).
 * - For models that fit fully in VRAM: pairs Flash Attention with quantized KV cache inside
 *   spare VRAM so no model layers get evicted to RAM.
 * - Uses physical cores (-t) for MoE token generation and full logical threads (-tb) for prefill.
 */
export function autoTune(
  meta: GgufMeta | null,
  size: number,
  vramTotal: number,
  reserveMiB = 1280,
  cpuThreads = 0,
  opts?: AutoTuneOpts,
): AutoTuneResult {
  const maxCtx = meta?.context_length || 32768;
  const fitsGpu = vramTotal > 0 && size < vramTotal * 0.85;
  const maxSpeed = reserveMiB <= 900;
  const reserveBytes = reserveMiB * 1024 * 1024;
  const moeCount = meta?.expert_count ?? 0;

  if (fitsGpu) {
    const tiers = [524288, 262144, 131072, 98304, 65536, 49152, 32768, 16384].filter((c) => c <= maxCtx);
    if (!tiers.length) tiers.push(Math.min(16384, maxCtx));
    const pickCtx = (budget: number, k: string, v: string) =>
      tiers.find((c) => kvBytes(meta, c, k, v, size) <= budget) ?? tiers[tiers.length - 1];

    const spare = Math.max(0, vramTotal - reserveBytes - size - 0.65e9 - (opts?.mmprojOnGpu ? 0.9e9 : 0));
    const useMtp = (opts?.forceMtp || (maxSpeed && spare > 1.45e9)) && !!meta?.nextn_layers;
    const kvBudget = Math.max(0.45e9, (spare - (useMtp ? 1.0e9 : 0)) * 0.85);
    const ctxAsym = opts?.targetCtx || pickCtx(kvBudget, "q8_0", "q4_0");
    if (!opts?.targetCtx && ctxAsym >= 65536 && kvBytes(meta, ctxAsym, "q8_0", "q4_0", size) <= kvBudget) {
      return { ctx: ctxAsym, draft: useMtp ? 2 : 0, fitsGpu, kv: "q4_0", kvK: "q8_0", kvV: "q4_0", threads: 0, threadsBatch: 0, loadMode: "", cpuMoe: false, moeCacheMib: 0, moeCacheCpuShare: 0, ubatch: 0, spec: useMtp ? "draft-mtp" : "none" };
    }
    const ctxQ4 = opts?.targetCtx || pickCtx(kvBudget, "q4_0", "q4_0");
    return { ctx: ctxQ4, draft: useMtp ? 2 : 0, fitsGpu, kv: "q4_0", kvK: "q4_0", kvV: "q4_0", threads: 0, threadsBatch: 0, loadMode: "", cpuMoe: false, moeCacheMib: 0, moeCacheCpuShare: 0, ubatch: 0, spec: useMtp ? "draft-mtp" : "none" };
  }

  // MoE model that spills VRAM on a >= 6 GB GPU:
  // Dynamic GPU expert cache (-ngl 99 -cmoe --moe-cache-mib) + hybrid CPU miss compute (--moe-cache-cpu-share 0.92)
  // + tight -ub at 524k (frees ~800 MiB for the GPU expert cache) + zero-VRAM ngram-mod speculative decoding.
  if (moeCount >= 16 && vramTotal >= 6e9) {
    const kvK = opts?.kvK && opts.kvK !== "auto" ? opts.kvK : "q4_0";
    const kvV = opts?.kvV && opts.kvV !== "auto" ? opts.kvV : "q4_0";
    // Keep safe live VRAM headroom for desktop/browser without double-subtracting desktop VRAM
    const headroomMiB = reserveMiB <= 800 ? 448 : Math.min(reserveMiB, 896);
    const rawUsableMiB =
      opts?.vramFree && opts.vramFree > 0
        ? opts.vramFree / 1048576 - headroomMiB
        : vramTotal / 1048576 - 850 - headroomMiB;
    const usableMiB = Math.max(
      0,
      rawUsableMiB - (opts?.forceMtp ? 1500 : 0) - (opts?.mmprojOnGpu ? 900 : 0),
    );

    const layers = meta?.block_count || 40;
    const sizeScale = Math.max(0.92, Math.min(1.12, size / 30e9));
    // Non-MoE GPU weights: embeddings + output + attention + recurrent + shared experts (~2.32 GB on Qwen4 Q4_K_XL)
    const nonMoeMiB = Math.round(Math.min((size / 1048576) * 0.32, Math.max(1150, layers * 52 * sizeScale)));
    const indexerFactor = (meta?.full_attention_interval ?? 0) >= 4 ? 1.137 : 1.0;
    const maxUsefulCacheMiB = Math.floor(((size / 1048576) * 0.85) / 256) * 256;

    const fixedMiB = (ctx: number, ub: number) => {
      const kvMiB = Math.ceil((kvBytes(meta, ctx, kvK, kvV, size) * indexerFactor) / 1048576);
      const ubSlope = ub <= 64 ? 195 : ub <= 128 ? 265 : ub <= 256 ? 358 : 476;
      const computeMiB = Math.ceil(220 + (ctx / 131072) * ubSlope);
      return nonMoeMiB + kvMiB + computeMiB + 180;
    };

    const planFor = (ctx: number) => {
      const cacheFor = (ub: number) => Math.min(maxUsefulCacheMiB, Math.floor((usableMiB - fixedMiB(ctx, ub)) / 256) * 256);
      const c512 = cacheFor(512);
      const c256 = cacheFor(256);
      const c128 = cacheFor(128);
      const c64 = cacheFor(64);
      if (ctx >= 393216) {
        // At 384k-512k on 12 GB GPUs, -ub 64 frees ~650-1100 MiB of compute buffer directly into --moe-cache-mib
        // (raising GPU expert hit rate to ~76% and pushing Q4_K_XL to 42-44+ tok/s).
        // On 16-24 GB GPUs where larger ubatch still leaves >= 3.5-4 GB expert cache, prefer faster prefill.
        if (c512 >= 4096) return { ubatch: 512, moeCacheMib: c512 };
        if (c256 >= 3584) return { ubatch: 256, moeCacheMib: c256 };
        if (c128 >= 3584) return { ubatch: 128, moeCacheMib: c128 };
        return { ubatch: 64, moeCacheMib: Math.max(0, c64) };
      }
      if (c512 >= 3584 || c512 >= c256) return { ubatch: 512, moeCacheMib: Math.max(0, c512) };
      if (c256 >= 2560) return { ubatch: 256, moeCacheMib: Math.max(0, c256) };
      return { ubatch: 128, moeCacheMib: Math.max(0, c128) };
    };

    const tiers = [524288, 262144, 131072, 98304, 65536, 32768, 16384].filter((c) => c <= maxCtx);
    if (!tiers.length) tiers.push(Math.min(16384, maxCtx));

    let ctx = opts?.targetCtx || 0;
    if (!ctx) {
      ctx =
        tiers.find((c) => {
          const p = planFor(c);
          const minCache = c >= 524288 ? 2048 : c >= 262144 ? 2048 : 1024;
          return p.moeCacheMib >= minCache;
        }) ?? tiers[tiers.length - 1];
    }
    const plan = planFor(ctx);
    const genThreads = cpuThreads > 0 ? Math.max(2, Math.floor(cpuThreads / 2)) : 0;
    return {
      ctx,
      draft: opts?.forceMtp && meta?.nextn_layers ? 1 : 0,
      fitsGpu,
      kv: "q4_0",
      kvK,
      kvV,
      threads: genThreads,
      threadsBatch: genThreads > 0 && cpuThreads > genThreads ? cpuThreads : 0,
      loadMode: "",
      cpuMoe: true,
      moeCacheMib: plan.moeCacheMib,
      // Run 92% of cold misses on CPU (DDR4/DDR5 is 3x faster than PCIe Gen3) while streaming 8% to keep the GPU cache warm
      moeCacheCpuShare: plan.moeCacheMib > 0 ? 0.92 : 0,
      ubatch: plan.ubatch,
      spec: opts?.forceMtp && meta?.nextn_layers ? "draft-mtp" : "ngram-mod",
    };
  }

  // Dense or low-VRAM spill into RAM: keep KV cache compact (q4_0) and capped to a small slice of VRAM
  const tiers = [131072, 98304, 65536, 49152, 32768, 16384].filter((c) => c <= maxCtx);
  if (!tiers.length) tiers.push(Math.min(16384, maxCtx));
  const pickCtx = (budget: number, k: string, v: string) =>
    tiers.find((c) => kvBytes(meta, c, k, v, size) <= budget) ?? tiers[tiers.length - 1];

  const heavySpill = vramTotal > 0 && size > vramTotal * 1.05;
  const kvBudget = vramTotal > 0 ? Math.min(1.15e9, Math.max(0.55e9, vramTotal * 0.12)) : 1.0e9;
  const ctx = opts?.targetCtx || pickCtx(kvBudget, "q4_0", "q4_0");
  const genThreads = moeCount > 0 && cpuThreads > 0 ? Math.max(2, Math.floor(cpuThreads / 2)) : 0;
  return {
    ctx,
    draft: heavySpill && meta?.nextn_layers ? 1 : 0,
    fitsGpu,
    kv: "q4_0",
    kvK: "q4_0",
    kvV: "q4_0",
    threads: genThreads,
    threadsBatch: genThreads > 0 && cpuThreads > genThreads ? cpuThreads : 0,
    loadMode: "",
    cpuMoe: false,
    moeCacheMib: 0,
    moeCacheCpuShare: 0,
    ubatch: 0,
    spec: heavySpill && meta?.nextn_layers ? "draft-mtp" : "none",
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
