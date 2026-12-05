import { useEffect, useMemo, useState } from "react";
import {
  Cpu, Download, Search, Play, Power, Settings2, FolderOpen, Trash2, Loader2, Star, Eye, Heart, ArrowLeft, Pause, RotateCw, X,
  Mic, Volume2, Database, Activity, Terminal, Copy, Check, HardDrive, Thermometer, Zap, RefreshCw, Image as ImageIcon, Film, ArrowRight,
} from "lucide-react";
import { api, fmtBytes, fmtGB, type LocalModel } from "../lib/api";
import { defaultModelConfig, useStore } from "../lib/store";
import { autoTune, estimateFit, modelLabel, quantOf, recommend, type QuantFile } from "../lib/fit";
import { speedPair } from "../components/Chat";
import { allCreateModels, useCreate } from "../lib/create";
import { copyText } from "../lib/clipboard";
import { t } from "../lib/i18n";
import { Empty, Glide, Meter, Modal, Seg, Select, Slider, Sparkline, Toggle } from "../components/ui";
import { askConfirm } from "../components/dialogs";

type Tab = "local" | "discover" | "downloads" | "addons" | "monitor";

export function ModelsPage() {
  const [tab, setTab] = useState<Tab>("local");
  const downloads = useStore((s) => s.downloads);
  const running = Object.values(downloads).filter((d) => d.status === "running").length;
  return (
    <div className="page">
      <div className="page-head">
        <h2>{t("Models")}</h2>
        <Glide className="tabs">
          {(
            [
              ["local", t("My models"), Cpu],
              ["discover", t("Discover"), Search],
              ["downloads", t("Downloads") + (running ? ` · ${running}` : ""), Download],
              ["addons", t("Add-ons"), Zap],
              ["monitor", t("Monitor & API"), Activity],
            ] as const
          ).map(([k, label, Icon]) => (
            <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
              <Icon size={14} /> {label}
            </button>
          ))}
        </Glide>
      </div>
      <div className="page-body">
        {tab === "local" && <LocalTab goDiscover={() => setTab("discover")} />}
        {tab === "discover" && <DiscoverTab />}
        {tab === "downloads" && <DownloadsTab />}
        {tab === "addons" && <AddonsTab />}
        {tab === "monitor" && <MonitorTab />}
      </div>
    </div>
  );
}

function FitBadge({ size, meta, ctx, cacheK, cacheV }: { size: number; meta: LocalModel["meta"]; ctx: number; cacheK?: string; cacheV?: string }) {
  const stats = useStore((s) => s.stats);
  const chat = useStore((s) => s.engines.chat);
  // VRAM of our own running model is freed when switching, so don't count it.
  const own = chat?.status === "ready" && stats?.gpu ? Math.min(stats.gpu.mem_used, 11e9) * 0.85 : 0;
  const r = estimateFit(size, meta, ctx, stats, own, cacheK, cacheV);
  const label = r.fit === "gpu" ? t("Fits in GPU") : r.fit === "partial" ? `${t("GPU + RAM")} (${Math.round(r.gpuShare * 100)}% GPU)` : t("Too big");
  return (
    <span className={`fit fit-${r.fit}`} title={`${t("Needs about")} ${fmtGB(r.need)} · ${t("usable VRAM")} ${fmtGB(r.vramUsable)}`}>
      {label}
      {r.estTps > 0 && <span className="fit-tps">~{r.estTps < 10 ? r.estTps.toFixed(1) : Math.round(r.estTps)} tok/s</span>}
    </span>
  );
}

/* ---------------- Local ---------------- */

function LocalTab({ goDiscover }: { goDiscover: () => void }) {
  const models = useStore((s) => s.localModels);
  const refresh = useStore((s) => s.refreshModels);
  const chat = useStore((s) => s.engines.chat);
  const load = useStore((s) => s.loadModel);
  const unload = useStore((s) => s.unloadModel);
  const configs = useStore((s) => s.settings.modelConfigs);
  const [cfgFor, setCfgFor] = useState<LocalModel | null>(null);
  const [scanning, setScanning] = useState(false);
  useEffect(() => {
    refresh();
  }, []);
  const llms = models.filter((m) => m.kind === "llm");
  const others = models.filter((m) => m.kind !== "llm" && m.kind !== "mmproj" && m.kind !== "mtp");
  const pair = useMemo(() => speedPair(models, useStore.getState().settings), [models]);

  return (
    <div>
      <div className="row gap mb">
        <span className="muted">{t("Models found in your model folders.")}</span>
        <span className="grow" />
        <button className="btn ghost" onClick={async () => (setScanning(true), await refresh(), setScanning(false))}>
          {scanning ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />} {t("Rescan")}
        </button>
      </div>
      {llms.length === 0 && (
        <Empty icon={<Cpu size={30} />} title={t("No models yet")} text={t("Find and download a model that fits your computer.")}>
          <button className="btn primary" onClick={goDiscover}>
            <Search size={14} /> {t("Discover models")}
          </button>
        </Empty>
      )}
      {llms.length > 0 && <div className="section-title first">{t("Chat models")}</div>}
      <div className="cards">
        {llms.map((m) => {
          const saved = { ...defaultModelConfig(), ...configs[m.path] };
          const stSnap = useStore.getState();
          const tuneM = autoTune(m.meta, m.size, stSnap.stats?.gpu?.mem_total ?? 0, stSnap.settings.vramReserve, stSnap.stats?.cpu_threads ?? 0);
          const cfg = { ...saved, ctx: saved.ctx || tuneM.ctx };
          const active = chat?.model === m.path;
          const st = active ? chat?.status : "off";
          return (
            <div key={m.path} className={`model-card panel ${active && st === "ready" ? "active" : ""}`}>
              <div className="mc-top">
                <div className="mc-icon">
                  <Cpu size={18} />
                </div>
                <div className="mc-title">
                  <b className="ellipsis" title={m.file}>
                    {modelLabel(m.file)}
                    {pair && (m.path === pair.quality || m.path === pair.fast || m.path === pair.flash) && (
                      <span className="tag accent mc-role">{m.path === pair.flash ? t("Flash") : m.path === pair.fast ? t("Fast") : t("Quality")}</span>
                    )}
                  </b>
                  <span className="muted small ellipsis">{m.file}</span>
                </div>
              </div>
              <div className="tags">
                <span className="tag">{quantOf(m.file) || "?"}</span>
                <span className="tag">{fmtBytes(m.size)}</span>
                {m.meta?.size_label && <span className="tag">{m.meta.size_label}</span>}
                {m.meta?.arch && <span className="tag">{m.meta.arch}</span>}
                {m.meta?.context_length ? <span className="tag">{Math.round(m.meta.context_length / 1024)}k ctx</span> : null}
                {m.mmproj && cfg.mmproj !== "" && (
                  <span className="tag accent">
                    <Eye size={11} /> {t("Vision")}
                  </span>
                )}
                {m.meta?.expert_count ? <span className="tag">MoE {m.meta.expert_count}</span> : null}
              </div>
              <FitBadge size={m.size} meta={m.meta} ctx={cfg.ctx} cacheK={cfg.cacheK} cacheV={cfg.cacheV} />
              {active && st === "ready" && chat?.gpuLayers && (
                <div className="muted small">
                  {t("Layers on GPU")}: {chat.gpuLayers} · ctx {chat.nCtx}
                </div>
              )}
              {active && st === "error" && <pre className="err-box">{chat?.error}</pre>}
              <div className="mc-actions">
                {active && st === "loading" ? (
                  <button className="btn" onClick={() => unload()}>
                    <Loader2 size={14} className="spin" /> {t("Loading…")} <X size={13} />
                  </button>
                ) : active && st === "ready" ? (
                  <button className="btn" onClick={() => unload()}>
                    <Power size={14} /> {t("Unload")}
                  </button>
                ) : (
                  <button className="btn primary" onClick={() => load(m.path)}>
                    <Play size={14} /> {t("Load")}
                  </button>
                )}
                <button className="icon-btn" title={t("Model settings")} onClick={() => setCfgFor(m)}>
                  <Settings2 size={16} />
                </button>
                <button className="icon-btn" title={t("Open folder")} onClick={() => api.openPath(m.dir)}>
                  <FolderOpen size={16} />
                </button>
                <button
                  className="icon-btn"
                  title={t("Delete file")}
                  onClick={async () => {
                    if (!(await askConfirm(`${t("Delete")} ${m.file} (${fmtBytes(m.size)})?`))) return;
                    if (active) await unload();
                    await api.deleteModel(m.path).catch((e) => useStore.getState().toast(String(e), "error"));
                    refresh();
                  }}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
      <CreateModelsSection />
      {others.length > 0 && (
        <>
          <h4 className="section-title">{t("Helper models")}</h4>
          <div className="list">
            {others.map((m) => (
              <div key={m.path} className="list-row panel">
                {m.kind === "asr" ? <Mic size={15} /> : m.kind === "tts" ? <Volume2 size={15} /> : <Database size={15} />}
                <span className="ellipsis">{m.file}</span>
                <span className="tag">{m.kind}</span>
                <span className="grow" />
                <span className="muted small">{fmtBytes(m.size)}</span>
              </div>
            ))}
          </div>
        </>
      )}
      {cfgFor && <ModelConfigModal model={cfgFor} onClose={() => setCfgFor(null)} />}
    </div>
  );
}

function ModelConfigModal({ model, onClose }: { model: LocalModel; onClose: () => void }) {
  const saved = { ...defaultModelConfig(), ...useStore((s) => s.settings.modelConfigs[model.path]) };
  const st = useStore.getState();
  const vramTotal = st.stats?.gpu?.mem_total ?? 0;
  const cpuThreads = st.stats?.cpu_threads ?? 0;
  const reserve = saved.fitMargin || st.settings.vramReserve;
  const mmprojActive = saved.mmproj === null ? !!model.mmproj : !!saved.mmproj;
  const tuneAuto = autoTune(model.meta, model.size, vramTotal, reserve, cpuThreads, {
    forceMtp: saved.spec === "draft-mtp",
    mmprojOnGpu: mmprojActive && !saved.mmprojCpu,
    kvK: saved.cacheK,
    kvV: saved.cacheV,
  });
  const cfg = { ...saved, ctx: saved.ctx || tuneAuto.ctx };
  const tune = saved.ctx
    ? autoTune(model.meta, model.size, vramTotal, reserve, cpuThreads, {
        targetCtx: saved.ctx,
        forceMtp: saved.spec === "draft-mtp",
        mmprojOnGpu: mmprojActive && !saved.mmprojCpu,
        kvK: saved.cacheK,
        kvV: saved.cacheV,
      })
    : tuneAuto;
  const setCfg = (p: Partial<typeof cfg>) => useStore.getState().setModelConfig(model.path, p);
  const models = useStore((s) => s.localModels);
  const mmprojs = models.filter((m) => m.kind === "mmproj");
  const chat = useStore((s) => s.engines.chat);
  const maxCtx = model.meta?.context_length || 131072;
  const KV = ["auto", "f16", "q8_0", "q5_1", "q4_0"];
  const ctxPresets = [65536, 131072, 262144, 524288].filter((c) => c <= maxCtx);
  return (
    <Modal title={`${t("Model settings")} – ${model.file}`} onClose={onClose} wide>
      <div className="grid2">
        <div>
          <Slider
            label={t("Context length (memory of the chat)")}
            value={cfg.ctx}
            min={2048}
            max={maxCtx}
            step={1024}
            onChange={(v) => setCfg({ ctx: v })}
            fmt={(v) => `${Math.round(v / 1024)}k tokens ≈ ${Math.round((v * 0.75) / 1000)}k ${t("words")}`}
          />
          {ctxPresets.length > 0 && (
            <div className="chips" style={{ marginTop: 6, marginBottom: 6 }}>
              <button className={`chip ${saved.ctx === 0 ? "on" : ""}`} onClick={() => setCfg({ ctx: 0 })}>
                {t("Auto")} ({Math.round(tuneAuto.ctx / 1024)}k)
              </button>
              {ctxPresets.map((c) => (
                <button key={c} className={`chip ${saved.ctx === c ? "on" : ""}`} onClick={() => setCfg({ ctx: c })}>
                  {Math.round(c / 1024)}k
                </button>
              ))}
            </div>
          )}
          <div className="row gap wrap" style={{ alignItems: "center" }}>
            <FitBadge size={model.size} meta={model.meta} ctx={cfg.ctx} cacheK={cfg.cacheK === "auto" ? tune.kvK : cfg.cacheK} cacheV={cfg.cacheV === "auto" ? tune.kvV : cfg.cacheV} />
            {tune.cpuMoe && cfg.gpuLayers === "auto" && tune.moeCacheMib > 0 && (
              <span className="tag accent">
                MoE GPU cache: {(tune.moeCacheMib / 1024).toFixed(1)} GB
              </span>
            )}
          </div>
        </div>
        <div className="field">
          <label>{t("GPU layers")}</label>
          <Seg
            value={cfg.gpuLayers === "auto" || cfg.gpuLayers === "all" ? cfg.gpuLayers : "custom"}
            options={[
              { v: "auto", label: t("Auto-fit") },
              { v: "all", label: t("All") },
              { v: "custom", label: t("Custom") },
            ]}
            onChange={(v) => setCfg({ gpuLayers: v === "custom" ? String(model.meta?.block_count ? Math.floor(model.meta.block_count / 2) : 20) : v })}
          />
          {cfg.gpuLayers !== "auto" && cfg.gpuLayers !== "all" && (
            <Slider label={t("Layers on GPU")} value={Number(cfg.gpuLayers)} min={0} max={model.meta?.block_count || 100} step={1} onChange={(v) => setCfg({ gpuLayers: String(v) })} />
          )}
          <p className="muted small">{t("Auto-fit puts as many layers on the GPU as fit and the rest in RAM.")}</p>
        </div>
        <div className="field">
          <label>{t("KV cache precision (K / V)")}</label>
          <div className="row gap">
            <Select value={cfg.cacheK} options={KV.map((k) => ({ value: k, label: k }))} onChange={(v) => setCfg({ cacheK: v })} />
            <Select value={cfg.cacheV} options={KV.map((k) => ({ value: k, label: k }))} onChange={(v) => setCfg({ cacheV: v })} />
          </div>
          <p className="muted small">{t("q8_0 halves cache memory with almost no quality loss.")}</p>
        </div>
        <div className="field">
          <label>Flash Attention</label>
          <Seg value={cfg.flashAttn} options={[{ v: "auto", label: "Auto" }, { v: "on", label: "On" }, { v: "off", label: "Off" }]} onChange={(v) => setCfg({ flashAttn: v })} />
        </div>
        <div className="field">
          <label>{t("Vision projector (mmproj)")}</label>
          <Select
            value={cfg.mmproj === null ? "__auto" : cfg.mmproj}
            options={[
              { value: "__auto", label: `${t("Auto")} ${model.mmproj ? `(${model.mmproj.split("/").pop()})` : `(${t("none found")})`}` },
              { value: "", label: t("Off – saves ~1 GB VRAM") },
              ...mmprojs.map((m) => ({ value: m.path, label: m.file })),
            ]}
            onChange={(v) => setCfg({ mmproj: v === "__auto" ? null : v })}
          />
        </div>
        <div className="field">
          <label>{t("Speculative decoding")}</label>
          <Select
            value={cfg.spec}
            options={[
              { value: "auto", label: `${t("Auto (MTP when the model has it)")}${model.meta?.nextn_layers || model.mtp ? " ✓" : ""}` },
              { value: "none", label: t("Off") },
              { value: "draft-mtp", label: "MTP" },
              { value: "ngram-mod", label: t("N-gram (faster when repeating text/code)") },
            ]}
            onChange={(v) => setCfg({ spec: v })}
          />
          <Slider label={t("Draft tokens (0 = default)")} value={cfg.draftMax} min={0} max={6} step={1} onChange={(v) => setCfg({ draftMax: v })} />
        </div>
        <Slider label={t("CPU threads (0 = auto)")} value={cfg.threads} min={0} max={useStore.getState().stats?.cpu_threads ?? 16} step={1} onChange={(v) => setCfg({ threads: v })} />
        <div className="field">
          <Toggle value={cfg.mmprojCpu} onChange={(v) => setCfg({ mmprojCpu: v })} label={t("Run vision part on CPU (more VRAM for the model)")} />
          <Toggle value={cfg.mlock} onChange={(v) => setCfg({ mlock: v })} label={t("Lock model in RAM (mlock)")} />
          <label className="mt">{t("Extra llama-server arguments")}</label>
          <input className="input mono" value={cfg.extra} placeholder="--top-n-sigma 1" onChange={(e) => setCfg({ extra: e.target.value })} />
        </div>
      </div>
      <div className="dlg-btns">
        <button className="btn ghost" onClick={() => setCfg(defaultModelConfig())}>
          {t("Reset")}
        </button>
        <button
          className="btn primary"
          onClick={() => {
            onClose();
            useStore.getState().loadModel(model.path);
          }}
        >
          <Play size={14} /> {chat?.model === model.path && chat.status === "ready" ? t("Reload with these settings") : t("Load")}
        </button>
      </div>
    </Modal>
  );
}

/* ---------------- Discover ---------------- */

interface HfModel {
  id: string;
  downloads: number;
  likes: number;
  lastModified?: string;
  tags?: string[];
}

const SUGGEST = ["Qwen3.8 27B", "Qwen3.8 abliterated", "uncensored", "coder", "Gemma", "Llama", "Mistral", "vision", "embedding", "8B", "MoE"];

function DiscoverTab() {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<HfModel[]>([]);
  const [loading, setLoading] = useState(false);
  const [repo, setRepo] = useState<string | null>(null);
  const search = async (query: string) => {
    setLoading(true);
    try {
      const url = `https://huggingface.co/api/models?search=${encodeURIComponent(query)}&filter=gguf&sort=downloads&direction=-1&limit=40`;
      setResults(JSON.parse(await api.httpGetText(url)));
    } catch (e) {
      useStore.getState().toast(String(e), "error");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    search("");
  }, []);
  if (repo) return <RepoView id={repo} back={() => setRepo(null)} />;
  return (
    <div>
      <div className="search-big panel">
        <Search size={18} />
        <input
          placeholder={t("Search Hugging Face for GGUF models…")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && search(q)}
          autoFocus
        />
        {loading && <Loader2 size={16} className="spin" />}
        <button className="btn primary" onClick={() => search(q)}>
          {t("Search")}
        </button>
      </div>
      <div className="chips mb">
        {SUGGEST.map((s) => (
          <button key={s} className="chip" onClick={() => (setQ(s), search(s))}>
            {s}
          </button>
        ))}
      </div>
      <div className="list">
        {results.map((r) => (
          <button key={r.id} className="list-row panel hoverable" onClick={() => setRepo(r.id)}>
            <Cpu size={15} className="accent-ic" />
            <span className="ellipsis">
              <span className="muted">{r.id.split("/")[0]}/</span>
              <b>{r.id.split("/")[1]}</b>
            </span>
            <span className="grow" />
            <span className="muted small">
              <Download size={11} /> {Intl.NumberFormat(undefined, { notation: "compact" }).format(r.downloads ?? 0)}
            </span>
            <span className="muted small">
              <Heart size={11} /> {r.likes ?? 0}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

interface Group {
  key: string;
  quant: string;
  size: number;
  files: string[];
  mmproj: boolean;
}

function RepoView({ id, back }: { id: string; back: () => void }) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [readme, setReadme] = useState("");
  const [free, setFree] = useState(0);
  const settings = useStore((s) => s.settings);
  const stats = useStore((s) => s.stats);
  const start = useStore((s) => s.startDownload);
  const downloads = useStore((s) => s.downloads);
  const local = useStore((s) => s.localModels);
  useEffect(() => {
    (async () => {
      try {
        const tree: { type: string; path: string; size: number; lfs?: { size: number } }[] = JSON.parse(
          await api.httpGetText(`https://huggingface.co/api/models/${id}/tree/main?recursive=true`),
        );
        const ggufs = tree.filter((f) => f.type === "file" && f.path.endsWith(".gguf"));
        const map = new Map<string, Group>();
        for (const f of ggufs) {
          const size = f.lfs?.size ?? f.size;
          const key = f.path.replace(/-\d{5}-of-\d{5}\.gguf$/, ".gguf");
          const g = map.get(key) ?? { key, quant: quantOf(key), size: 0, files: [], mmproj: /mmproj/i.test(key) };
          g.size += size;
          g.files.push(f.path);
          map.set(key, g);
        }
        setGroups([...map.values()].sort((a, b) => Number(a.mmproj) - Number(b.mmproj) || a.size - b.size));
        api.httpGetText(`https://huggingface.co/${id}/raw/main/README.md`).then((r) => setReadme(r.replace(/^---[\s\S]*?---/, "").trim().slice(0, 1500))).catch(() => {});
      } catch (e) {
        useStore.getState().toast(String(e), "error");
        setGroups([]);
      }
    })();
    api.diskFree(settings.downloadDir).then(setFree);
  }, [id]);

  const own = useStore.getState().engines.chat?.status === "ready" && stats?.gpu ? stats.gpu.mem_used * 0.8 : 0;
  const rec = useMemo(
    () => (groups ? recommend(groups.filter((g) => !g.mmproj).map<QuantFile>((g) => ({ path: g.key, size: g.size, quant: g.quant })), stats, 16384, own) : null),
    [groups, stats?.gpu?.mem_total],
  );
  const repoName = id.split("/")[1];
  const destDir = `${settings.downloadDir}/${repoName}`;
  const isLocal = (f: string) => local.some((m) => m.path.endsWith(`/${repoName}/${f.split("/").pop()}`));
  const dlState = (f: string) => Object.values(downloads).find((d) => d.dest === `${destDir}/${f.split("/").pop()}`);

  const doDownload = (g: Group) => {
    for (const f of g.files) {
      start(f.split("/").pop()!, `https://huggingface.co/${id}/resolve/main/${f}`, `${destDir}/${f.split("/").pop()}`);
    }
    // grab a vision projector automatically if there is one
    if (!g.mmproj) {
      const mm = groups?.filter((x) => x.mmproj).sort((a, b) => (/f16|bf16/i.test(a.key) ? -1 : 1) - (/f16|bf16/i.test(b.key) ? -1 : 1))[0];
      if (mm && !isLocal(mm.files[0]) && !local.some((m) => m.kind === "mmproj" && m.dir.endsWith(repoName))) {
        for (const f of mm.files) start(f.split("/").pop()!, `https://huggingface.co/${id}/resolve/main/${f}`, `${destDir}/${f.split("/").pop()}`);
      }
    }
    useStore.getState().toast(t("Download started"), "success");
  };

  return (
    <div>
      <div className="row gap mb">
        <button className="btn ghost" onClick={back}>
          <ArrowLeft size={14} /> {t("Back")}
        </button>
        <h3 className="ellipsis">{id}</h3>
        <span className="grow" />
        <span className="muted small">
          <HardDrive size={12} /> {fmtGB(free)} {t("free")}
        </span>
      </div>
      {readme && <div className="readme panel muted small">{readme}…</div>}
      {!groups ? (
        <div className="pad">
          <Loader2 className="spin" />
        </div>
      ) : (
        <div className="list">
          {groups.map((g) => {
            const d = dlState(g.files[g.files.length - 1]);
            const have = g.files.every(isLocal);
            return (
              <div key={g.key} className={`list-row panel ${rec === g.key ? "recommended" : ""}`}>
                {g.mmproj ? <Eye size={15} /> : <Cpu size={15} />}
                <span className="ellipsis" title={g.key}>
                  {g.key.split("/").pop()}
                </span>
                {rec === g.key && (
                  <span className="tag accent">
                    <Star size={11} /> {t("Best for your PC")}
                  </span>
                )}
                {g.mmproj && <span className="tag">{t("Vision projector")}</span>}
                {g.files.length > 1 && <span className="tag">{g.files.length} parts</span>}
                <span className="grow" />
                {!g.mmproj && <FitBadge size={g.size} meta={null} ctx={16384} />}
                <span className="muted small size-col">{fmtBytes(g.size)}</span>
                {have ? (
                  <span className="tag ok">
                    <Check size={11} /> {t("Installed")}
                  </span>
                ) : d && d.status === "running" ? (
                  <span className="muted small">{d.total ? Math.round((d.received / d.total) * 100) : 0}%</span>
                ) : (
                  <button className="btn small" disabled={g.size > free} onClick={() => doDownload(g)}>
                    <Download size={13} /> {t("Download")}
                  </button>
                )}
              </div>
            );
          })}
          {groups.length === 0 && <div className="muted pad">{t("No GGUF files in this repository.")}</div>}
        </div>
      )}
    </div>
  );
}

/* ---------------- Downloads ---------------- */

function DownloadsTab() {
  const downloads = useStore((s) => s.downloads);
  const start = useStore((s) => s.startDownload);
  const cancel = useStore((s) => s.cancelDownload);
  const list = Object.values(downloads);
  if (!list.length) return <Empty icon={<Download size={30} />} title={t("No downloads")} text={t("Downloads from Discover and Add-ons show up here.")} />;
  return (
    <div className="list">
      {list.map((d) => {
        const pct = d.total ? (d.received / d.total) * 100 : 0;
        const eta = d.speed > 0 && d.total ? (d.total - d.received) / d.speed : 0;
        return (
          <div key={d.id} className="dl-row panel">
            <div className="row gap">
              <b className="ellipsis">{d.name}</b>
              <span className="grow" />
              <span className="muted small">
                {fmtBytes(d.received)} / {d.total ? fmtBytes(d.total) : "?"}
                {d.status === "running" && d.speed > 0 && ` · ${fmtBytes(d.speed)}/s · ${eta > 3600 ? `${(eta / 3600).toFixed(1)} h` : `${Math.ceil(eta / 60)} min`}`}
              </span>
              {d.status === "running" && (
                <button className="icon-btn" title={t("Pause")} onClick={() => cancel(d.id)}>
                  <Pause size={15} />
                </button>
              )}
              {(d.status === "paused" || d.status === "error") && (
                <button className="icon-btn" title={t("Resume")} onClick={() => start(d.name, d.url, d.dest)}>
                  <RotateCw size={15} />
                </button>
              )}
              {d.status !== "running" && (
                <button
                  className="icon-btn"
                  title={t("Remove from list")}
                  onClick={() =>
                    useStore.setState((s) => {
                      const c = { ...s.downloads };
                      delete c[d.id];
                      return { downloads: c };
                    })
                  }
                >
                  <X size={15} />
                </button>
              )}
            </div>
            <div className="meter-bar">
              <div className={`meter-fill ${d.status}`} style={{ width: `${d.status === "done" ? 100 : pct}%` }} />
            </div>
            {d.error && <div className="err-text small">{d.error}</div>}
            {d.status === "done" && <div className="ok-text small">✓ {d.dest}</div>}
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- Add-ons ---------------- */

const ADDONS = [
  {
    key: "asr",
    setting: "asrModel" as const,
    icon: Mic,
    title: "Speech recognition",
    desc: "Talk instead of typing. Qwen3-ASR 0.6B, understands German + English, runs on the CPU.",
    repo: "ggml-org/Qwen3-ASR-0.6B-GGUF",
    files: ["Qwen3-ASR-0.6B-Q8_0.gguf", "mmproj-Qwen3-ASR-0.6B-Q8_0.gguf"],
    size: 1.02e9,
  },
  {
    key: "tts",
    setting: "ttsModel" as const,
    icon: Volume2,
    title: "Natural voice",
    desc: "Reads answers aloud with a natural voice (Qwen3-TTS 1.7B, 10 languages, can copy a voice). Slower than the robot voice on CPU.",
    repo: "ggml-org/Qwen3-TTS-12Hz-1.7B-Base-GGUF",
    files: ["Qwen3-TTS-12Hz-1.7B-Base-Q4_K_M.gguf", "mmproj-Qwen3-TTS-12Hz-1.7B-Base-Q8_0.gguf"],
    size: 1.48e9,
  },
  {
    key: "embed",
    setting: "embedModel" as const,
    icon: Database,
    title: "Smart document search",
    desc: "Finds the right parts of your documents by meaning, not just keywords (Qwen3-Embedding 0.6B).",
    repo: "Qwen/Qwen3-Embedding-0.6B-GGUF",
    files: ["Qwen3-Embedding-0.6B-Q8_0.gguf"],
    size: 0.64e9,
  },
];

function AddonsTab() {
  const settings = useStore((s) => s.settings);
  const set = useStore((s) => s.set);
  const local = useStore((s) => s.localModels);
  const downloads = useStore((s) => s.downloads);
  const start = useStore((s) => s.startDownload);
  const dir = `${settings.downloadDir}/addons`;
  const pathOf = (f: string) => local.find((m) => m.file === f)?.path;

  useEffect(() => {
    const patch: Record<string, string> = {};
    for (const a of ADDONS) {
      const p = pathOf(a.files[0]);
      if (p && !settings[a.setting]) patch[a.setting] = p;
    }
    if (Object.keys(patch).length) set(patch);
    if (patch.ttsModel && settings.ttsEngine === "espeak") set({ ttsEngine: "neural" });
  }, [local]);

  return (
    <div className="cards">
      {ADDONS.map((a) => {
        const installed = a.files.every((f) => pathOf(f));
        const dls = a.files.map((f) => Object.values(downloads).find((d) => d.dest === `${dir}/${f}`)).filter(Boolean);
        const running = dls.some((d) => d!.status === "running");
        const pct = running ? (dls.reduce((x, d) => x + d!.received, 0) / a.size) * 100 : 0;
        const active = !!settings[a.setting];
        return (
          <div key={a.key} className="model-card panel addon">
            <div className="mc-top">
              <div className="mc-icon">
                <a.icon size={18} />
              </div>
              <div className="mc-title">
                <b>{t(a.title)}</b>
                <span className="muted small">{a.repo}</span>
              </div>
            </div>
            <p className="muted small">{t(a.desc)}</p>
            <div className="mc-actions">
              {installed ? (
                <Toggle value={active} onChange={(v) => set({ [a.setting]: v ? pathOf(a.files[0]) : null } as never)} label={active ? t("On") : t("Off")} />
              ) : running ? (
                <div className="grow">
                  <div className="meter-bar">
                    <div className="meter-fill" style={{ width: `${Math.min(100, pct)}%` }} />
                  </div>
                </div>
              ) : (
                <button
                  className="btn primary"
                  onClick={() => {
                    for (const f of a.files) start(f, `https://huggingface.co/${a.repo}/resolve/main/${f}`, `${dir}/${f}`);
                  }}
                >
                  <Download size={14} /> {t("Install")} · {fmtGB(a.size)}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------------- Monitor ---------------- */

function MonitorTab() {
  const stats = useStore((s) => s.stats);
  const hist = useStore((s) => s.statsHistory);
  const engines = useStore((s) => s.engines);
  const logs = useStore((s) => s.logs);
  const settings = useStore((s) => s.settings);
  const [role, setRole] = useState("chat");
  const [copied, setCopied] = useState("");
  const g = stats?.gpu;
  const chat = engines.chat;
  const host = settings.apiHost === "0.0.0.0" ? "<this-pc-ip>" : "127.0.0.1";
  const base = `http://${host}:${settings.apiPort}/v1`;
  const curl = `curl ${base}/chat/completions \\\n  -H "Content-Type: application/json"${settings.apiKey ? ` \\\n  -H "Authorization: Bearer ${settings.apiKey}"` : ""} \\\n  -d '{"messages":[{"role":"user","content":"Hello!"}]}'`;
  const copy = (s: string, k: string) => {
    void copyText(s);
    setCopied(k);
    setTimeout(() => setCopied(""), 1200);
  };
  return (
    <div className="monitor">
      <div className="mon-grid">
        <div className="panel mon-card">
          <div className="mon-head">
            <Cpu size={15} /> {g?.name ?? "GPU"}
            <span className="grow" />
            {g && (
              <span className="muted small">
                <Thermometer size={11} /> {g.temp}°C · {g.power.toFixed(0)} W
              </span>
            )}
          </div>
          {g ? (
            <>
              <Meter label="VRAM" value={g.mem_used} max={g.mem_total} text={`${fmtBytes(g.mem_used)} / ${fmtBytes(g.mem_total)}`} />
              <Sparkline data={hist.map((h) => h.vram)} />
              <Meter label={t("GPU load")} value={g.util} max={100} />
              <Sparkline data={hist.map((h) => h.gpu)} color="var(--c3)" />
            </>
          ) : (
            <p className="muted">{t("No NVIDIA GPU detected")}</p>
          )}
        </div>
        <div className="panel mon-card">
          <div className="mon-head">
            <HardDrive size={15} /> {stats?.cpu_name ?? "CPU"}
          </div>
          {stats && (
            <>
              <Meter label="RAM" value={stats.ram_used} max={stats.ram_total} text={`${fmtBytes(stats.ram_used)} / ${fmtBytes(stats.ram_total)}`} color="var(--c2)" />
              <Sparkline data={hist.map((h) => h.ram)} color="var(--c2)" />
              <Meter label={`CPU (${stats.cpu_threads} ${t("threads")})`} value={stats.cpu} max={100} color="var(--c4)" />
              <Sparkline data={hist.map((h) => h.cpu)} color="var(--c4)" />
              {stats.swap_total > 0 && <Meter label="Swap" value={stats.swap_used} max={stats.swap_total} text={`${fmtBytes(stats.swap_used)} / ${fmtBytes(stats.swap_total)}`} color="var(--warn)" />}
            </>
          )}
        </div>
        <div className="panel mon-card">
          <div className="mon-head">
            <Zap size={15} /> {t("Engines")}
          </div>
          {Object.entries(engines).filter(([, e]) => e.status !== "off").length === 0 && <p className="muted">{t("Nothing running")}</p>}
          {Object.entries(engines)
            .filter(([, e]) => e.status !== "off")
            .map(([r, e]) => (
              <div key={r} className="engine-row">
                <span className={`dot st-${e.status}`} />
                <b>{r}</b>
                <span className="ellipsis muted small">{e.model?.split("/").pop()}</span>
                <span className="grow" />
                <span className="muted small">:{e.port}</span>
                <button
                  className="icon-btn tiny"
                  title={t("Stop")}
                  onClick={async () => {
                    await api.engineStop(r);
                    useStore.setState((s) => ({ engines: { ...s.engines, [r]: { status: "off" } } }));
                  }}
                >
                  <Power size={13} />
                </button>
              </div>
            ))}
          {chat?.status === "ready" && (
            <div className="muted small mt">
              {t("Layers on GPU")}: {chat.gpuLayers ?? "?"} · ctx {chat.nCtx} · {chat.vision ? t("vision on") : t("text only")}
            </div>
          )}
        </div>
      </div>

      <div className="panel api-card">
        <div className="mon-head">
          <Terminal size={15} /> {t("Local API (OpenAI-compatible)")}
          <span className="grow" />
          <span className={`tag ${chat?.status === "ready" ? "ok" : ""}`}>{chat?.status === "ready" ? t("online") : t("offline – load a model")}</span>
        </div>
        <p className="muted small">{t("Other apps (VS Code extensions, SillyTavern, Open WebUI, scripts…) can use your model through this address. Change host, port and key in Settings.")}</p>
        <div className="row gap">
          <code className="code-inline grow">{base}</code>
          <button className="icon-btn" onClick={() => copy(base, "base")}>
            {copied === "base" ? <Check size={14} /> : <Copy size={14} />}
          </button>
        </div>
        <pre className="code-pre">{curl}</pre>
        <button className="btn ghost small" onClick={() => copy(curl, "curl")}>
          {copied === "curl" ? <Check size={13} /> : <Copy size={13} />} {t("Copy example")}
        </button>
      </div>

      <div className="panel logs-card">
        <div className="mon-head">
          <Terminal size={15} /> {t("Engine logs")}
          <span className="grow" />
          <Seg value={role} options={["chat", "embed", "asr", "tts"].map((r) => ({ v: r, label: r }))} onChange={setRole} />
        </div>
        <pre className="logs">
          {logs
            .filter((l) => l.role === role)
            .slice(-300)
            .map((l) => l.line)
            .join("\n") || t("No logs yet.")}
        </pre>
      </div>
    </div>
  );
}

/* ---------------- image & video models ---------------- */

function CreateModelsSection() {
  const installed = useCreate((s) => s.installed);
  const customModels = useCreate((s) => s.customModels);
  const discoveredModels = useCreate((s) => s.discoveredModels);
  const checkFiles = useCreate((s) => s.checkFiles);
  const img = useStore((s) => s.engines.image);
  const loaded = useCreate((s) => s.loadedModel);
  const setPage = useStore((s) => s.setPage);
  const de = useStore((s) => s.settings.lang === "de");
  const models = useMemo(() => allCreateModels(customModels, discoveredModels), [customModels, discoveredModels]);
  useEffect(() => {
    checkFiles();
  }, []);
  return (
    <>
      <div className="section-title">{t("Image & video models")}</div>
      <div className="cards">
        {models.map((m) => {
          const on = loaded === m.id && img?.status === "ready";
          return (
            <div key={m.id} className={`model-card panel ${on ? "active" : ""}`}>
              <div className="mc-top">
                <div className="mc-icon">{m.kind === "image" ? <ImageIcon size={18} /> : <Film size={18} />}</div>
                <div className="mc-title">
                  <b className="ellipsis">{m.name}</b>
                  <span className="muted small ellipsis">
                    {m.kind === "image" ? t("Image") : t("Video")}
                    {m.sizeGB > 0 ? ` · ~${m.sizeGB} GB` : ""}
                    {m.source === "custom" ? ` · ${t("Custom")}` : m.source === "discovered" ? ` · ${t("Local")}` : ""}
                  </span>
                </div>
              </div>
              <span className="muted small">{de ? m.descDe : m.desc}</span>
              <div className="mc-actions">
                {installed[m.id] === false ? (
                  <span className="tag warn-tag">{t("Not installed")}</span>
                ) : (
                  <button
                    className="btn"
                    onClick={() => {
                      useCreate.getState().setModel(m.id);
                      setPage("create");
                    }}
                  >
                    {t("Open in Create")} <ArrowRight size={14} />
                  </button>
                )}
                {on && <span className="tag ok">{t("loaded")}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
