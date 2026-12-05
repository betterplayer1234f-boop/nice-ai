import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Image as ImageIcon, Film, Aperture, Loader2, X, Square, Download, FolderOpen, Trash2, Star, Copy, RotateCcw, PenLine,
  ImagePlus, Clapperboard, ChevronDown, Power, Volume2, Dices, Check, Plus, RefreshCw, Pencil, FolderPlus,
} from "lucide-react";
import { api, fmtBytes } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { db, uid, type Creation } from "../lib/db";
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";
import {
  CREATE_MODELS, SD_SAMPLERS, allCreateModels, cancelCreation, defaultGenParams, dropFileUrl, fileUrl, generateCreation,
  improvePrompt, modelById, paramsFor, scannedToCustom, stopEngine, useCreate,
  type CreateInputMode, type CreateKind, type CreateModel, type CreateModelId, type CustomCreateModel, type PicInput,
} from "../lib/create";
import { askConfirm } from "../components/dialogs";
import { Chaser, Modal, Seg, SegBox, Select, Toggle } from "../components/ui";

function useFileUrl(path?: string) {
  const [u, setU] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    setU(null);
    if (path) fileUrl(path).then((x) => on && setU(x)).catch(() => on && setU(null));
    return () => {
      on = false;
    };
  }, [path]);
  return u;
}

const fmtTime = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

function imageSize(src: string): Promise<{ w: number; h: number }> {
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight });
    im.onerror = () => res({ w: 0, h: 0 });
    im.src = src;
  });
}

export function CreatePage() {
  const modelId = useCreate((s) => s.modelId);
  const setModel = useCreate((s) => s.setModel);
  const customModels = useCreate((s) => s.customModels);
  const discoveredModels = useCreate((s) => s.discoveredModels);
  const checkFiles = useCreate((s) => s.checkFiles);
  const all = useMemo(() => allCreateModels(customModels, discoveredModels), [customModels, discoveredModels]);
  const activeModel = all.find((m) => m.id === modelId) ?? all[0] ?? CREATE_MODELS[0];
  const kind = activeModel.kind;
  const [viewing, setViewing] = useState<Creation | null>(null);
  const [pic, setPic] = useState<PicInput | null>(null);
  const [editing, setEditing] = useState<{ model: CustomCreateModel; isNew: boolean } | null>(null);
  const [showDirs, setShowDirs] = useState(false);

  useEffect(() => {
    checkFiles();
  }, []);

  useEffect(() => {
    if (activeModel.id !== modelId) setModel(activeModel.id);
  }, [activeModel.id, modelId]);

  const switchKind = (k: CreateKind) => {
    if (k === kind) return;
    const last = localStorage.getItem(`niceai-create-last-${k}`) as CreateModelId | null;
    const hit = last ? all.find((m) => m.id === last && m.kind === k) : undefined;
    const fallback = all.find((m) => m.kind === k && useCreate.getState().installed[m.id] !== false) ?? all.find((m) => m.kind === k);
    if (hit) setModel(hit.id);
    else if (fallback) setModel(fallback.id);
  };
  useEffect(() => {
    try {
      localStorage.setItem(`niceai-create-last-${kind}`, activeModel.id);
    } catch {
      /* ignore */
    }
  }, [activeModel.id, kind]);

  const openNewModel = () => {
    const def = defaultGenParams(kind);
    setEditing({
      isNew: true,
      model: {
        id: `custom-${uid()}`,
        kind,
        name: "",
        mode: "full",
        modelPath: "",
        sampler: "euler",
        input: kind === "video" ? "start" : "img2img",
        offloadToCpu: true,
        flashAttn: true,
        vaeTiling: kind === "video",
        extraArgs: "",
        defaults: def,
      },
    });
  };

  return (
    <div className="page create-page">
      <div className="page-head row-head">
        <h2>{t("Create")}</h2>
        <SegBox className="kind-seg">
          <button className={kind === "image" ? "on" : ""} onClick={() => switchKind("image")}>
            <ImageIcon size={14} /> {t("Image")}
          </button>
          <button className={kind === "video" ? "on" : ""} onClick={() => switchKind("video")}>
            <Film size={14} /> {t("Video")}
          </button>
        </SegBox>
        <div className="grow" />
        <EngineChip />
      </div>
      <div className="create-layout">
        <CreateForm
          activeModel={activeModel}
          allModels={all}
          pic={pic}
          setPic={setPic}
          onAddModel={openNewModel}
          onEditModel={(m) => {
            if (m.custom) setEditing({ isNew: false, model: { ...m.custom, defaults: { ...m.custom.defaults } } });
            else if (m.scanned) setEditing({ isNew: true, model: scannedToCustom(m.scanned) });
          }}
          onOpenDirs={() => setShowDirs(true)}
        />
        <section className="create-stage">
          <Stage onOpen={setViewing} />
          <Gallery onOpen={setViewing} />
        </section>
      </div>
      {editing && (
        <CreateModelModal
          initial={editing.model}
          isNew={editing.isNew}
          onClose={() => setEditing(null)}
          onSave={(m) => {
            if (editing.isNew) useCreate.getState().addCustomModel(m);
            else useCreate.getState().updateCustomModel(m.id, m);
            setEditing(null);
          }}
        />
      )}
      {showDirs && <CreateDirsModal onClose={() => setShowDirs(false)} />}
      {viewing && (
        <Viewer
          item={viewing}
          onClose={() => setViewing(null)}
          onUse={(c, asInput) => {
            setViewing(null);
            if (asInput) {
              const target =
                asInput === "video"
                  ? (all.find((m) => m.kind === "video" && m.id === localStorage.getItem("niceai-create-last-video"))?.id ?? all.find((m) => m.kind === "video")?.id ?? "wan22")
                  : (all.find((m) => m.kind === "image" && m.id === localStorage.getItem("niceai-create-last-image"))?.id ?? all.find((m) => m.kind === "image")?.id ?? "qwen-image");
              setModel(target);
              setPic({ path: c.paths[0], w: (c.params.width as number) ?? 0, h: (c.params.height as number) ?? 0 });
            } else {
              if (modelById(c.model)) setModel(c.model as CreateModelId);
              useCreate.getState().setPrompt(c.prompt);
              useCreate.getState().setParams(c.model as CreateModelId, {
                ...(c.params as object),
                seed: (c.seeds[0] ?? -1) as number,
              });
            }
          }}
        />
      )}
    </div>
  );
}

/* ---------------- engine status ---------------- */

function EngineChip() {
  const eng = useStore((s) => s.engines.image);
  const chat = useStore((s) => s.engines.chat);
  const chatBefore = useCreate((s) => s.chatBefore);
  const job = useCreate((s) => s.job);
  const stats = useStore((s) => s.stats);
  const [busy, setBusy] = useState(false);
  const status = eng?.status ?? "off";
  const vram = stats?.gpu ? `${fmtBytes(stats.gpu.mem_used)} / ${fmtBytes(stats.gpu.mem_total)}` : "";
  const label =
    status === "ready" ? `${eng?.model} · ${t("ready")}` : status === "loading" ? `${t("Loading")} ${eng?.model}…` : status === "error" ? t("Image engine error") : t("Image engine off");
  return (
    <div className="engine-chip-wrap">
      <span className={`engine-chip st-${status}`} title={eng?.error ?? vram}>
        <span className="dot" />
        {label}
        {vram && status !== "off" && <span className="muted small">{vram}</span>}
      </span>
      {status !== "off" && (
        <button
          className="btn small"
          disabled={busy || !!job}
          title={t("Stop the image engine and free the graphics card for chatting")}
          onClick={async () => {
            setBusy(true);
            await stopEngine(true);
            setBusy(false);
          }}
        >
          {busy ? <Loader2 size={13} className="spin" /> : <Power size={13} />}
          {chatBefore ? t("Back to chat model") : t("Free graphics card")}
        </button>
      )}
      {status === "off" && chat?.status === "ready" && <span className="muted small">{t("The chat model makes room when you create.")}</span>}
    </div>
  );
}

/* ---------------- form ---------------- */

function CreateForm({
  activeModel: m,
  allModels,
  pic,
  setPic,
  onAddModel,
  onEditModel,
  onOpenDirs,
}: {
  activeModel: CreateModel;
  allModels: CreateModel[];
  pic: PicInput | null;
  setPic: (p: PicInput | null) => void;
  onAddModel: () => void;
  onEditModel: (m: CreateModel) => void;
  onOpenDirs: () => void;
}) {
  const modelId = m.id;
  const setModel = useCreate((s) => s.setModel);
  const prompt = useCreate((s) => s.prompt);
  const setPrompt = useCreate((s) => s.setPrompt);
  const setParams = useCreate((s) => s.setParams);
  const checkFiles = useCreate((s) => s.checkFiles);
  const deleteCustomModel = useCreate((s) => s.deleteCustomModel);
  useCreate((s) => s.params[modelId]); // re-render on change
  const installed = useCreate((s) => s.installed);
  const job = useCreate((s) => s.job);
  const chatReady = useStore((s) => s.engines.chat?.status === "ready");
  const de = useStore((s) => s.settings.lang === "de");
  const prm = paramsFor(modelId);
  const [adv, setAdv] = useState(false);
  const [improving, setImproving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [drag, setDrag] = useState(false);
  const picUrl = useFileUrl(pic?.path);
  const picSrc = pic?.dataUrl ?? picUrl;
  const models = allModels.filter((x) => x.kind === m.kind);
  const ta = useRef<HTMLTextAreaElement>(null);

  // match the output shape to a given picture
  useEffect(() => {
    if (!pic?.w || !pic?.h) return;
    const ar = pic.w / pic.h;
    const best = [...m.sizes].sort((a, b) => Math.abs(Math.log(a.w / a.h / ar)) - Math.abs(Math.log(b.w / b.h / ar)))[0];
    if (best) setParams(modelId, { width: best.w, height: best.h });
  }, [pic, modelId]);

  const addPicFile = async (f: File) => {
    if (!f.type.startsWith("image/")) return;
    const dataUrl = await new Promise<string>((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result));
      r.readAsDataURL(f);
    });
    const { w, h } = await imageSize(dataUrl);
    setPic({ dataUrl, w, h });
  };
  const pickPic = async () => {
    const f = await open({ multiple: false, filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }] });
    if (typeof f === "string") {
      const u = await fileUrl(f, f.toLowerCase().endsWith(".png") ? "image/png" : f.toLowerCase().endsWith(".webp") ? "image/webp" : "image/jpeg");
      const { w, h } = await imageSize(u);
      setPic({ path: f, w, h });
    }
  };

  const go = async () => {
    if (!prompt.trim() || job) return;
    const c = await generateCreation({ prompt: prompt.trim(), image: pic });
    if (c) useStore.getState().toast(c.kind === "image" ? (de ? "Bild fertig ✓" : "Image ready ✓") : de ? "Video fertig ✓" : "Video ready ✓", "success");
  };
  const improve = async () => {
    if (!prompt.trim()) return;
    setImproving(true);
    try {
      const out = await improvePrompt(prompt.trim(), m.kind);
      if (out) setPrompt(out);
    } finally {
      setImproving(false);
    }
  };

  const rescan = async () => {
    setScanning(true);
    try {
      await checkFiles();
    } finally {
      setScanning(false);
    }
  };

  const missing = installed[modelId] === false;
  const sizeOn = (w: number, h: number) => prm.width === w && prm.height === h;

  return (
    <aside
      className={`create-form ${drag ? "drag" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        const f = e.dataTransfer.files[0];
        if (f) addPicFile(f);
      }}
    >
      <div className="cf-scroll">
        <div className="cf-section">
          <div className="cf-label">
            <span>{t("Model")}</span>
            <span className="grow" />
            <button className="icon-btn tiny" title={t("Model folders")} onClick={onOpenDirs}>
              <FolderPlus size={13} />
            </button>
            <button className="icon-btn tiny" title={t("Scan folders for models")} onClick={rescan}>
              <RefreshCw size={12} className={scanning ? "spin" : ""} />
            </button>
            <button className="link-btn" onClick={onAddModel} title={t("Add any image or video model (.gguf, .safetensors, .ckpt)")}>
              <Plus size={12} /> {t("Add model")}
            </button>
          </div>
          <div className="model-picks">
            {models.map((x) => (
              <div
                key={x.id}
                role="button"
                tabIndex={0}
                className={`model-pick ${x.id === modelId ? "on" : ""}`}
                onClick={() => setModel(x.id)}
                onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setModel(x.id)}
              >
                <div className="mp-top">
                  <b className="ellipsis">{x.name}</b>
                  {x.audio && (
                    <span className="tag" title={t("Makes sound too")}>
                      <Volume2 size={11} /> {t("Sound")}
                    </span>
                  )}
                  {x.source === "custom" && <span className="tag">{t("Custom")}</span>}
                  {x.source === "discovered" && <span className="tag">{t("Local")}</span>}
                  {installed[x.id] === false && <span className="tag warn-tag">{t("Not installed")}</span>}
                  <span className="grow" />
                  {(x.source === "custom" || x.source === "discovered") && (
                    <button
                      className="icon-btn tiny hover-only"
                      title={x.source === "custom" ? t("Edit") : t("Customize model")}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditModel(x);
                      }}
                    >
                      <Pencil size={11} />
                    </button>
                  )}
                  {x.source === "custom" && (
                    <button
                      className="icon-btn tiny hover-only"
                      title={t("Delete")}
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (await askConfirm(`${t("Remove model")} "${x.name}"?`)) deleteCustomModel(x.id);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                  {x.id === modelId && <Check size={14} className="accent-ic mp-check" />}
                </div>
                <div className="muted small">{de ? x.descDe : x.desc}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="cf-section">
          <div className="cf-label">
            {m.kind === "image" ? t("What should the picture show?") : t("What should happen in the video?")}
            <button className="link-btn" disabled={!chatReady || improving || !prompt.trim()} onClick={improve} title={chatReady ? t("Let the chat model write a detailed prompt") : t("Needs the chat model to be loaded")}>
              {improving ? <Loader2 size={12} className="spin" /> : <PenLine size={12} />} {t("Improve")}
            </button>
          </div>
          <textarea
            ref={ta}
            className="input prompt-box"
            rows={5}
            value={prompt}
            placeholder={m.kind === "image" ? t("e.g. a cozy wooden cabin in snowy mountains at night, warm light in the windows, photo") : t("e.g. a red fox runs through a snowy forest, the camera follows it, soft morning light")}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                go();
              }
            }}
          />
        </div>

        <div className="cf-section">
          <div className="cf-label">{m.kind === "image" ? t("Change a picture (optional)") : t("Start from a picture (optional)")}</div>
          {pic && picSrc ? (
            <div className="pic-in">
              <img src={picSrc} />
              <div className="col grow">
                <span className="small">{m.kind === "image" ? t("The AI changes this picture as you describe.") : t("The video starts with this picture.")}</span>
                <span className="muted small">
                  {pic.w}×{pic.h}
                </span>
              </div>
              <button className="icon-btn" onClick={() => setPic(null)} title={t("Remove")}>
                <X size={15} />
              </button>
            </div>
          ) : (
            <button className="pic-drop" onClick={pickPic}>
              <ImagePlus size={16} />
              <span>{t("Choose or drop a picture")}</span>
            </button>
          )}
        </div>

        <div className="cf-section">
          <div className="cf-label">{t("Format")}</div>
          <div className="size-picks">
            {m.sizes.map((s) => (
              <button key={s.label} className={`size-pick ${sizeOn(s.w, s.h) ? "on" : ""}`} onClick={() => setParams(modelId, { width: s.w, height: s.h })} title={`${s.w}×${s.h}`}>
                <i style={{ aspectRatio: `${s.w} / ${s.h}` }} />
                <span>{s.label}</span>
              </button>
            ))}
          </div>
        </div>

        {m.kind === "image" ? (
          <div className="cf-section">
            <div className="cf-label">{t("How many")}</div>
            <SegBox>
              {[1, 2, 4].map((n) => (
                <button key={n} className={prm.count === n ? "on" : ""} onClick={() => setParams(modelId, { count: n })}>
                  {n}
                </button>
              ))}
            </SegBox>
          </div>
        ) : (
          <div className="cf-section">
            <div className="cf-label">{t("Length")}</div>
            <SegBox>
              {(m.lengths ?? [{ frames: 33, label: "1.4 s" }, { frames: 49, label: "2 s" }, { frames: 81, label: "3.4 s" }, { frames: 121, label: "5 s" }]).map((l) => (
                <button key={l.frames} className={prm.frames === l.frames ? "on" : ""} onClick={() => setParams(modelId, { frames: l.frames })}>
                  {l.label}
                </button>
              ))}
            </SegBox>
          </div>
        )}

        <div className="cf-section">
          <button className="adv-toggle" onClick={() => setAdv(!adv)}>
            <ChevronDown size={14} className={`chev ${adv ? "open-down" : ""}`} /> {t("More settings")}
          </button>
          {adv && (
            <div className="adv">
              <div className="adv-row">
                <span>{t("Sampler")}</span>
                <div style={{ width: 150 }}>
                  <Select
                    value={prm.sampler || m.sampler}
                    options={SD_SAMPLERS.map((s) => ({ value: s, label: s }))}
                    onChange={(v) => setParams(modelId, { sampler: v })}
                  />
                </div>
              </div>
              <div className="adv-row">
                <span>{t("Steps")}</span>
                <input className="input num-sm" type="number" min={1} max={100} value={prm.steps} onChange={(e) => setParams(modelId, { steps: Math.max(1, Number(e.target.value) || 1) })} />
              </div>
              <div className="adv-row">
                <span title={t("How strictly the AI follows the prompt. 1 = off (fastest, right for turbo models).")}>{t("Prompt strength (CFG)")}</span>
                <input className="input num-sm" type="number" min={1} max={20} step={0.5} value={prm.cfg} onChange={(e) => setParams(modelId, { cfg: Math.max(1, Number(e.target.value) || 1) })} />
              </div>
              {m.kind === "image" && m.input === "img2img" && pic && (
                <div className="adv-row">
                  <span>{t("Strength")}</span>
                  <input
                    className="input num-sm"
                    type="number"
                    min={0.05}
                    max={1}
                    step={0.05}
                    value={prm.strength}
                    onChange={(e) => setParams(modelId, { strength: Math.min(1, Math.max(0.05, Number(e.target.value) || 0.75)) })}
                  />
                </div>
              )}
              {m.kind === "video" && (
                <div className="adv-row">
                  <span>{t("Frames / FPS")}</span>
                  <span className="row gap">
                    <input className="input num-sm" type="number" min={9} max={401} value={prm.frames} onChange={(e) => setParams(modelId, { frames: Math.max(9, Number(e.target.value) || 49) })} />
                    <input className="input num-sm" type="number" min={8} max={60} value={prm.fps} onChange={(e) => setParams(modelId, { fps: Math.max(8, Number(e.target.value) || 24) })} />
                  </span>
                </div>
              )}
              <div className="adv-row">
                <span>{t("Seed")}</span>
                <div className="row gap">
                  <input className="input num-sm" type="number" value={prm.seed} onChange={(e) => setParams(modelId, { seed: Math.round(Number(e.target.value)) || -1 })} />
                  <button className="icon-btn" title={t("Random every time")} onClick={() => setParams(modelId, { seed: -1 })}>
                    <Dices size={15} />
                  </button>
                </div>
              </div>
              <div className="adv-row">
                <span>{t("Size")}</span>
                <span className="row gap">
                  <input className="input num-sm" type="number" step={32} min={256} max={2048} value={prm.width} onChange={(e) => setParams(modelId, { width: Math.round((Number(e.target.value) || 512) / 32) * 32 })} />
                  ×
                  <input className="input num-sm" type="number" step={32} min={256} max={2048} value={prm.height} onChange={(e) => setParams(modelId, { height: Math.round((Number(e.target.value) || 512) / 32) * 32 })} />
                </span>
              </div>
              {prm.cfg > 1 && (
                <div className="adv-col">
                  <span>{t("Avoid (negative prompt)")}</span>
                  <textarea className="input" rows={2} value={prm.negative} onChange={(e) => setParams(modelId, { negative: e.target.value })} />
                </div>
              )}
              <button className="btn small ghost" onClick={() => useCreate.setState((s) => ({ params: { ...s.params, [modelId]: undefined } }))}>
                <RotateCcw size={13} /> {t("Reset to recommended")}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="cf-go">
        {missing && <div className="muted small">{t("Model files not found on disk. Add your own model above or download the files.")}</div>}
        {job ? (
          <button className="btn go-btn" onClick={cancelCreation}>
            <Square size={14} /> {t("Stop")}
          </button>
        ) : (
          <button className="btn primary go-btn" disabled={!prompt.trim() || missing} onClick={go}>
            {m.kind === "image" ? <Aperture size={15} /> : <Clapperboard size={15} />}
            {m.kind === "image" ? (prm.count > 1 ? `${t("Create")} ${prm.count} ${t("images")}` : t("Create image")) : t("Create video")}
            <kbd>Ctrl+Enter</kbd>
          </button>
        )}
      </div>
    </aside>
  );
}

/* ---------------- Add / Edit Custom Model Modal ---------------- */

const MODEL_FILTER = [{ name: "Models", extensions: ["gguf", "safetensors", "ckpt", "pt"] }];

function PathField({
  label,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  value?: string;
  placeholder?: string;
  onChange: (v: string) => void;
}) {
  const browse = async () => {
    const f = await open({ multiple: false, filters: MODEL_FILTER });
    if (typeof f === "string") onChange(f);
  };
  return (
    <div className="field">
      <label>{label}</label>
      <div className="row gap">
        <input className="input mono grow" value={value ?? ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn small" onClick={browse}>
          <FolderOpen size={13} />
        </button>
      </div>
    </div>
  );
}

function CreateModelModal({
  initial,
  isNew,
  onClose,
  onSave,
}: {
  initial: CustomCreateModel;
  isNew: boolean;
  onClose: () => void;
  onSave: (m: CustomCreateModel) => void;
}) {
  const [m, setM] = useState<CustomCreateModel>(initial);
  const [showEncoders, setShowEncoders] = useState(
    () => !!(initial.vaePath || initial.llmPath || initial.t5xxlPath || initial.clipLPath || initial.clipGPath || initial.audioVaePath || initial.mode === "split"),
  );
  const set = (p: Partial<CustomCreateModel>) => setM((x) => ({ ...x, ...p }));
  const setDef = (p: Partial<CustomCreateModel["defaults"]>) => setM((x) => ({ ...x, defaults: { ...x.defaults, ...p } }));

  const valid = !!m.name.trim() && !!m.modelPath.trim();

  return (
    <Modal title={isNew ? t("Add image / video model") : `${t("Edit model")} – ${m.name}`} onClose={onClose} wide>
      <div className="col gap">
        <div className="grid2">
          <div className="field">
            <label>{t("Name")}</label>
            <input className="input" autoFocus placeholder="e.g. Flux.1 Dev, SDXL, Wan 2.2, LTX-2…" value={m.name} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="field">
            <label>{t("Type")}</label>
            <Seg
              value={m.kind}
              options={[
                { v: "image", label: t("Image") },
                { v: "video", label: t("Video") },
              ]}
              onChange={(kind) => {
                const d = defaultGenParams(kind);
                set({ kind, input: kind === "video" ? "start" : "img2img", vaeTiling: kind === "video", defaults: { ...d, ...m.defaults, frames: kind === "video" ? (m.defaults.frames || 49) : 0, fps: kind === "video" ? (m.defaults.fps || 24) : 0 } });
              }}
            />
          </div>
        </div>

        <div className="field">
          <label>{t("Model format")}</label>
          <Seg
            value={m.mode}
            options={[
              { v: "full", label: t("Full checkpoint (-m)") },
              { v: "split", label: t("Split diffusion (--diffusion-model)") },
            ]}
            onChange={(mode) => {
              set({ mode });
              if (mode === "split") setShowEncoders(true);
            }}
          />
        </div>

        <PathField
          label={m.mode === "split" ? t("Diffusion model file (--diffusion-model)") : t("Model file (-m)")}
          value={m.modelPath}
          placeholder="~/models/create/..."
          onChange={(modelPath) => {
            const name = m.name.trim() ? m.name : modelPath.split("/").pop()?.replace(/\.(gguf|safetensors|ckpt|pt)$/i, "").replace(/[-_]+/g, " ") ?? "";
            set({ modelPath, name });
          }}
        />

        <button type="button" className="adv-toggle" onClick={() => setShowEncoders(!showEncoders)}>
          <ChevronDown size={14} className={`chev ${showEncoders ? "open-down" : ""}`} /> {t("VAE, text encoders & companion files (optional)")}
        </button>

        {showEncoders && (
          <div className="adv">
            <div className="grid2">
              <PathField label="VAE (--vae)" value={m.vaePath} placeholder="optional" onChange={(vaePath) => set({ vaePath })} />
              <PathField label="T5-XXL (--t5xxl)" value={m.t5xxlPath} placeholder="Flux / SD3 / Wan" onChange={(t5xxlPath) => set({ t5xxlPath })} />
              <PathField label="LLM encoder (--llm)" value={m.llmPath} placeholder="Qwen-Image / Flux.2 / LTX-2" onChange={(llmPath) => set({ llmPath })} />
              <PathField label="LLM vision (--llm_vision)" value={m.llmVisionPath} placeholder="mmproj (optional)" onChange={(llmVisionPath) => set({ llmVisionPath })} />
              <PathField label="CLIP-L (--clip_l)" value={m.clipLPath} placeholder="Flux / SDXL / SD3" onChange={(clipLPath) => set({ clipLPath })} />
              <PathField label="CLIP-G (--clip_g)" value={m.clipGPath} placeholder="SDXL / SD3" onChange={(clipGPath) => set({ clipGPath })} />
              <PathField label="CLIP vision (--clip_vision)" value={m.clipVisionPath} placeholder="I2V / IP-Adapter" onChange={(clipVisionPath) => set({ clipVisionPath })} />
              <PathField label="Audio VAE (--audio-vae)" value={m.audioVaePath} placeholder="LTX-2 / LTX-2.5 audio" onChange={(audioVaePath) => set({ audioVaePath, audio: !!audioVaePath.trim() })} />
              <PathField label="High-noise diffusion" value={m.highNoisePath} placeholder="Wan 2.2 MoE" onChange={(highNoisePath) => set({ highNoisePath })} />
              <PathField label="Motion module" value={m.motionModulePath} placeholder="AnimateDiff" onChange={(motionModulePath) => set({ motionModulePath })} />
            </div>
          </div>
        )}

        <div className="grid2">
          <div className="field">
            <label>{t("Default sampler")}</label>
            <Select value={m.sampler} options={SD_SAMPLERS.map((s) => ({ value: s, label: s }))} onChange={(sampler) => set({ sampler })} />
          </div>
          <div className="field">
            <label>{t("Image input mode")}</label>
            <Select<CreateInputMode>
              value={m.input}
              options={
                m.kind === "video"
                  ? [{ value: "start", label: t("Start frame (I2V)") }]
                  : [
                      { value: "img2img", label: t("Image-to-Image (init_image)") },
                      { value: "edit", label: t("Reference / Edit (ref_images)") },
                    ]
              }
              onChange={(input) => set({ input })}
            />
          </div>
          <div className="field">
            <label>{t("Default steps / CFG / Flow shift")}</label>
            <div className="row gap">
              <input className="input num-sm" type="number" min={1} max={100} title="Steps" value={m.defaults.steps ?? 20} onChange={(e) => setDef({ steps: Math.max(1, Number(e.target.value) || 20) })} />
              <input className="input num-sm" type="number" min={1} max={20} step={0.5} title="CFG" value={m.defaults.cfg ?? 4} onChange={(e) => setDef({ cfg: Math.max(1, Number(e.target.value) || 1) })} />
              <input
                className="input num-sm"
                type="number"
                step={0.5}
                placeholder="shift"
                title="Flow shift (optional)"
                value={m.flowShift ?? ""}
                onChange={(e) => set({ flowShift: e.target.value ? Number(e.target.value) : undefined })}
              />
            </div>
          </div>
          <div className="field">
            <label>{t("Extra sd-server arguments")}</label>
            <input className="input mono" placeholder="--max-vram -1" value={m.extraArgs ?? ""} onChange={(e) => set({ extraArgs: e.target.value })} />
          </div>
        </div>

        <div className="row gap wrap">
          <Toggle value={m.offloadToCpu !== false} onChange={(offloadToCpu) => set({ offloadToCpu })} label="--offload-to-cpu" />
          <Toggle value={m.flashAttn !== false} onChange={(flashAttn) => set({ flashAttn })} label="--flash-attn on" />
          <Toggle value={!!m.vaeTiling} onChange={(vaeTiling) => set({ vaeTiling })} label="--vae-tiling" />
        </div>
      </div>

      <div className="dlg-btns">
        <button type="button" className="btn ghost" onClick={onClose}>
          {t("Cancel")}
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!valid}
          onClick={() => onSave({ ...m, name: m.name.trim(), modelPath: m.modelPath.trim() })}
        >
          {t("Save")}
        </button>
      </div>
    </Modal>
  );
}

function CreateDirsModal({ onClose }: { onClose: () => void }) {
  const dirs = useCreate((s) => s.modelDirs);
  const setDirs = useCreate((s) => s.setModelDirs);
  const addDir = async () => {
    const d = await open({ directory: true });
    if (typeof d === "string" && !dirs.includes(d)) setDirs([...dirs, d]);
  };
  return (
    <Modal title={t("Image & video model folders")} onClose={onClose}>
      <p className="muted small">{t("NiceAI scans these folders for .gguf, .safetensors and .ckpt image/video models and pairs companion VAE/encoder files automatically.")}</p>
      <div className="col gap">
        {dirs.map((d, i) => (
          <div key={d} className="row gap">
            <code className="code-inline grow ellipsis">{d}</code>
            <button className="icon-btn tiny" onClick={() => api.openPath(d)}>
              <FolderOpen size={13} />
            </button>
            {dirs.length > 1 && (
              <button className="icon-btn tiny" onClick={() => setDirs(dirs.filter((_, j) => j !== i))}>
                <Trash2 size={13} />
              </button>
            )}
          </div>
        ))}
        <button className="btn small" onClick={addDir}>
          <Plus size={13} /> {t("Add folder")}
        </button>
      </div>
      <div className="dlg-btns">
        <button className="btn primary" onClick={onClose}>
          {t("Done")}
        </button>
      </div>
    </Modal>
  );
}

/* ---------------- current job / last result ---------------- */

const STAGE: Record<string, string> = {
  queued: "Waiting",
  waiting: "Waiting",
  preparing: "Preparing",
  conditioning: "Reading the prompt",
  sampling: "Painting",
  vae_encode: "Reading the picture",
  vae_decode: "Finishing",
  audio_decode: "Making the sound",
  encoding: "Saving",
  upscaling: "Upscaling",
};

function Stage({ onOpen }: { onOpen: (c: Creation) => void }) {
  const job = useCreate((s) => s.job);
  const eng = useStore((s) => s.engines.image);
  const latest = useLiveQuery(() => db.creations.orderBy("createdAt").last(), []);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!job) return;
    const i = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(i);
  }, [job]);

  if (job) {
    const m = modelById(job.modelId);
    const pct = job.total ? Math.min(100, Math.round(((job.completed ?? 0) / job.total) * 100)) : null;
    const phaseText =
      job.phase === "engine"
        ? eng?.status === "loading"
          ? `${t("Loading")} ${m?.short ?? job.modelId}… ${t("(first time takes a while)")}`
          : t("Starting…")
        : job.phase === "saving"
          ? t("Saving")
          : t(STAGE[job.stage] ?? job.stage ?? "Working");
    return (
      <div className="stage panel live">
        <div className="stage-canvas" style={{ aspectRatio: `${paramsFor(job.modelId).width} / ${paramsFor(job.modelId).height}` }}>
          {job.preview ? <img src={job.preview} className="preview-img" /> : <div className="stage-wait"><Chaser className="big" /></div>}
        </div>
        <div className="stage-info">
          <div className="row gap">
            <b>{phaseText}</b>
            {job.stage === "sampling" && job.total ? (
              <span className="muted small">
                {t("step")} {job.completed}/{job.total}
                {job.pass > 1 ? ` · ${t("pass")} ${job.pass}` : ""}
              </span>
            ) : null}
            <span className="grow" />
            <span className="muted small mono">{fmtTime(now - job.started)}</span>
          </div>
          <div className="meter-bar">
            <div className={`meter-fill ${pct === null ? "indet" : ""}`} style={{ width: pct === null ? "35%" : `${pct}%` }} />
          </div>
          <div className="muted small clamp2">{job.prompt}</div>
        </div>
      </div>
    );
  }
  if (!latest) {
    return (
      <div className="stage panel empty-stage">
        <Aperture size={22} />
        <h3>{t("Make pictures and videos – right here on your PC")}</h3>
        <p className="muted">{t("Describe what you want on the left and press Create. Everything stays on your computer.")}</p>
      </div>
    );
  }
  return <LatestCard c={latest} onOpen={onOpen} />;
}

function LatestCard({ c, onOpen }: { c: Creation; onOpen: (c: Creation) => void }) {
  const [idx, setIdx] = useState(0);
  const path = c.paths[Math.min(idx, c.paths.length - 1)];
  const url = useFileUrl(path);
  const m = modelById(c.model);
  useEffect(() => setIdx(0), [c.id]);
  return (
    <div className="stage panel">
      <div className="stage-canvas" onClick={() => onOpen(c)} style={{ aspectRatio: `${c.params.width as number} / ${c.params.height as number}` }}>
        {url ? c.kind === "video" ? <video src={url} controls autoPlay loop className="preview-img" onClick={(e) => e.stopPropagation()} /> : <img src={url} className="preview-img" /> : <Loader2 className="spin" />}
      </div>
      <div className="stage-info">
        <div className="row gap">
          <span className="small clamp2 grow">{c.prompt}</span>
          {c.paths.length > 1 && (
            <SegBox>
              {c.paths.map((_, i) => (
                <button key={i} className={i === idx ? "on" : ""} onClick={() => setIdx(i)}>
                  {i + 1}
                </button>
              ))}
            </SegBox>
          )}
        </div>
        <div className="row gap muted small">
          <span>{m?.short ?? c.model}</span>
          <span>
            {c.params.width as number}×{c.params.height as number}
          </span>
          {c.ms ? <span>{fmtTime(c.ms)}</span> : null}
          <span className="grow" />
          <button className="btn small ghost" onClick={() => api.openPath(path)}>
            <Download size={13} /> {t("Open")}
          </button>
          <button className="btn small ghost" onClick={() => onOpen(c)}>
            {t("Details")}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- gallery ---------------- */

type Filter = "all" | "image" | "video" | "fav";

function Gallery({ onOpen }: { onOpen: (c: Creation) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const all = useLiveQuery(() => db.creations.orderBy("createdAt").reverse().toArray(), []) ?? [];
  const items = useMemo(() => all.filter((c) => (filter === "all" ? true : filter === "fav" ? c.fav : c.kind === filter)), [all, filter]);
  if (all.length === 0) return null;
  return (
    <div className="gallery">
      <div className="gallery-head">
        <b>{t("Your creations")}</b>
        <span className="muted small">{all.length}</span>
        <span className="grow" />
        <SegBox>
          {(
            [
              ["all", t("All")],
              ["image", t("Images")],
              ["video", t("Videos")],
              ["fav", "★"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>
              {l}
            </button>
          ))}
        </SegBox>
        <button className="icon-btn" title={t("Open folder")} onClick={() => api.openPath(useCreate.getState().outDir)}>
          <FolderOpen size={15} />
        </button>
      </div>
      <div className="gallery-grid">
        {items.map((c) => (
          <Thumb key={c.id} c={c} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
}

function Thumb({ c, onOpen }: { c: Creation; onOpen: (c: Creation) => void }) {
  const url = useFileUrl(c.paths[0]);
  return (
    <button className="thumb" onClick={() => onOpen(c)} title={c.prompt}>
      {url ? (
        c.kind === "video" ? (
          <video src={url} muted loop preload="metadata" onMouseEnter={(e) => e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => e.currentTarget.pause()} />
        ) : (
          <img src={url} loading="lazy" />
        )
      ) : (
        <span className="thumb-missing" />
      )}
      <span className="thumb-badges">
        {c.kind === "video" && <Film size={12} />}
        {c.paths.length > 1 && <span>{c.paths.length}</span>}
        {c.fav && <Star size={12} fill="currentColor" />}
      </span>
    </button>
  );
}

/* ---------------- viewer ---------------- */

function Viewer({ item, onClose, onUse }: { item: Creation; onClose: () => void; onUse: (c: Creation, asInput?: "image" | "video") => void }) {
  const [idx, setIdx] = useState(0);
  const c = useLiveQuery(() => db.creations.get(item.id), [item.id]) ?? item;
  const path = c.paths[Math.min(idx, c.paths.length - 1)];
  const url = useFileUrl(path);
  const m = modelById(c.model);
  const outDir = useCreate((s) => s.outDir);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") setIdx((i) => Math.min(c.paths.length - 1, i + 1));
      if (e.key === "ArrowLeft") setIdx((i) => Math.max(0, i - 1));
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [c.paths.length, onClose]);

  const del = async () => {
    if (!(await askConfirm(t("Delete this creation? The files are deleted from your disk too.")))) return;
    for (const p of c.paths) {
      await api.deleteOutput(p, outDir).catch(() => {});
      dropFileUrl(p);
    }
    await db.creations.delete(c.id);
    onClose();
  };

  return (
    <div className="viewer-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="viewer">
        <div className="viewer-media" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
          {url ? c.kind === "video" ? <video src={url} controls autoPlay loop /> : <img src={url} /> : <Loader2 className="spin" />}
        </div>
        <aside className="viewer-side">
          <div className="row gap">
            <b className="grow">{m?.name ?? c.model}</b>
            <button className={`icon-btn ${c.fav ? "on" : ""}`} title={t("Favorite")} onClick={() => db.creations.update(c.id, { fav: !c.fav })}>
              <Star size={16} fill={c.fav ? "currentColor" : "none"} />
            </button>
            <button className="icon-btn" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
          {c.paths.length > 1 && (
            <SegBox>
              {c.paths.map((_, i) => (
                <button key={i} className={i === idx ? "on" : ""} onClick={() => setIdx(i)}>
                  {i + 1}
                </button>
              ))}
            </SegBox>
          )}
          <div className="viewer-prompt">{c.prompt}</div>
          <div className="kv">
            <span>{t("Size")}</span>
            <span>
              {c.params.width as number}×{c.params.height as number}
            </span>
            {c.kind === "video" && (
              <>
                <span>{t("Length")}</span>
                <span>
                  {(((c.params.frames as number) || 0) / ((c.params.fps as number) || 24)).toFixed(1)} s · {c.params.fps as number} fps
                </span>
              </>
            )}
            <span>{t("Steps")}</span>
            <span>{c.params.steps as number}</span>
            <span>{t("Seed")}</span>
            <span className="mono">{c.seeds[idx] ?? "–"}</span>
            {c.ms ? (
              <>
                <span>{t("Time")}</span>
                <span>{fmtTime(c.ms)}</span>
              </>
            ) : null}
            <span>{t("Created")}</span>
            <span>{new Date(c.createdAt).toLocaleString()}</span>
          </div>
          <div className="viewer-actions">
            <button className="btn" onClick={() => onUse(c)}>
              <RotateCcw size={14} /> {t("Use these settings again")}
            </button>
            {c.kind === "image" && (
              <>
                <button className="btn" onClick={() => onUse({ ...c, paths: [path] }, "image")}>
                  <ImagePlus size={14} /> {t("Change this picture")}
                </button>
                <button className="btn" onClick={() => onUse({ ...c, paths: [path] }, "video")}>
                  <Film size={14} /> {t("Turn into a video")}
                </button>
              </>
            )}
            <button
              className="btn"
              onClick={() => {
                void copyText(c.prompt);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />} {t("Copy prompt")}
            </button>
            <button className="btn" onClick={() => api.openPath(path)}>
              <Download size={14} /> {t("Open file")}
            </button>
            <button className="btn danger-btn" onClick={del}>
              <Trash2 size={14} /> {t("Delete")}
            </button>
          </div>
          <div className="muted small ellipsis" title={path}>
            {path}
          </div>
        </aside>
      </div>
    </div>
  );
}
