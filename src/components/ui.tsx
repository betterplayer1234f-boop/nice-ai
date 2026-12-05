import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, X } from "lucide-react";
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";

/** false when animations are switched off in Settings or by the system */
export function motionOn() {
  return document.querySelector(".app")?.getAttribute("data-motion") !== "off" && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Sliding highlight. Put <i className="thumb" /> as a direct child of the container and give the
 * active child the class "on" – the thumb glides to it. Position comes in as CSS variables
 * (--tx/--ty/--tw/--th) so each container decides in CSS what the thumb looks like (pill, underline…).
 */
export function useThumb<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const thumb = el?.querySelector<HTMLElement>(":scope > .thumb");
    if (!el || !thumb) return;
    let placed = false;
    const place = () => {
      const on = el.querySelector<HTMLElement>(":scope > .on");
      if (!on) {
        thumb.style.opacity = "0";
        placed = false;
        return;
      }
      // the first placement must not glide in from the corner
      if (!placed) thumb.style.transition = "none";
      thumb.style.setProperty("--tx", on.offsetLeft + "px");
      thumb.style.setProperty("--ty", on.offsetTop + "px");
      thumb.style.setProperty("--tw", on.offsetWidth + "px");
      thumb.style.setProperty("--th", on.offsetHeight + "px");
      thumb.style.opacity = "1";
      if (!placed) {
        void thumb.offsetWidth;
        thumb.style.transition = "";
        placed = true;
      }
    };
    place();
    const mo = new MutationObserver(place);
    mo.observe(el, { attributes: true, attributeFilter: ["class"], subtree: true, childList: true });
    const ro = new ResizeObserver(place);
    ro.observe(el);
    document.fonts?.ready.then(place).catch(() => {});
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, []);
  return ref;
}

/** A container whose active child (class "on") gets the sliding highlight. */
export function Glide({ className = "", children, as: Tag = "div", ...rest }: HTMLAttributes<HTMLElement> & { as?: "div" | "nav" }) {
  const ref = useThumb<HTMLElement>();
  return (
    <Tag ref={ref as never} className={`glide ${className}`} {...rest}>
      <i className="thumb" aria-hidden />
      {children}
    </Tag>
  );
}

/** Segmented control box: <SegBox><button className="on">A</button><button>B</button></SegBox> */
export function SegBox({ className = "", children, ...rest }: HTMLAttributes<HTMLElement>) {
  return (
    <Glide className={`seg ${className}`} {...rest}>
      {children}
    </Glide>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: { v: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <SegBox>
      {options.map((o) => (
        <button key={o.v} className={o.v === value ? "on" : ""} onClick={() => onChange(o.v)}>
          {o.label}
        </button>
      ))}
    </SegBox>
  );
}

/** Small "busy" light: a lit segment runs along a row of segments. Used instead of spinners for the AI itself. */
export function Chaser({ className = "" }: { className?: string }) {
  return (
    <span className={`chaser ${className}`} aria-hidden>
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export type ActivityKind = "loading" | "thinking" | "cooking" | "writing" | "searching" | "running" | "compacting";

const ACTIVITY_LABELS: Record<ActivityKind, string> = {
  loading: "Loading…",
  thinking: "Thinking…",
  cooking: "Cooking…",
  writing: "Writing…",
  searching: "Searching…",
  running: "Running…",
  compacting: "Compacting memory…",
};

/** Contextual animated status line ("Loading…", "Thinking…", "Cooking…", "Writing…", etc.) with live timer. */
export function ActivityStatus({
  kind,
  label,
  detail,
  meta,
  started,
  className = "",
}: {
  kind: ActivityKind;
  label?: string;
  detail?: ReactNode;
  meta?: ReactNode;
  started?: number;
  className?: string;
}) {
  const [elapsed, setElapsed] = useState(() => (started ? Math.max(0, Math.floor((Date.now() - started) / 1000)) : 0));
  useEffect(() => {
    if (!started) return;
    setElapsed(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    const i = setInterval(() => setElapsed(Math.max(0, Math.floor((Date.now() - started) / 1000))), 1000);
    return () => clearInterval(i);
  }, [started]);
  return (
    <div className={`activity-pill act-${kind} ${className}`}>
      <Chaser />
      <span className="act-label">{label ?? t(ACTIVITY_LABELS[kind])}</span>
      {detail && <span className="act-detail ellipsis">{detail}</span>}
      {(meta || (started && elapsed > 0)) && (
        <span className="act-meta mono">
          {meta}
          {meta && started && elapsed > 0 ? " · " : ""}
          {started && elapsed > 0 ? `${elapsed}s` : ""}
        </span>
      )}
    </div>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts">
      {toasts.map((x) => (
        <div key={x.id} className={`toast ${x.kind}`} style={{ "--life": x.kind === "error" ? "7000ms" : "3500ms" } as React.CSSProperties}>
          <span className="toast-dot" />
          {x.text}
        </div>
      ))}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal panel ${wide ? "wide" : ""}`}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label?: ReactNode }) {
  return (
    <label className="toggle-row" onClick={(e) => e.stopPropagation()}>
      <span className={`toggle ${value ? "on" : ""}`} onClick={() => onChange(!value)} role="switch" aria-checked={value}>
        <span className="knob" />
      </span>
      {label && <span>{label}</span>}
    </label>
  );
}

export function Slider({ label, value, min, max, step, onChange, hint, fmt }: {
  label: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; hint?: string; fmt?: (v: number) => string;
}) {
  const pct = max > min ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0;
  return (
    <div className="slider-row" title={hint}>
      <div className="slider-top">
        <span>{label}</span>
        <input
          className="num"
          type="number"
          value={value}
          step={step}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      </div>
      <input type="range" min={min} max={max} step={step} value={value} style={{ "--pct": `${pct}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
      {fmt && <div className="muted small">{fmt(value)}</div>}
    </div>
  );
}

/** Segmented level meter (the bar is cut into small segments in CSS). */
export function Meter({ label, value, max, color, text }: { label: string; value: number; max: number; color?: string; text?: string }) {
  const pct = max ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="meter">
      <div className="meter-top">
        <span>{label}</span>
        <span className="meter-val">{text ?? `${pct.toFixed(0)}%`}</span>
      </div>
      <div className="meter-bar">
        <div className="meter-fill" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

export function Sparkline({ data, color = "var(--accent)", h = 34 }: { data: number[]; color?: string; h?: number }) {
  const w = 120;
  if (data.length < 2) return <svg width="100%" height={h} />;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${h - (Math.min(100, v) / 100) * (h - 2) - 1}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" width="100%" height={h} className="spark">
      <polyline points={`0,${h} ${pts} ${w},${h}`} fill={color} opacity="0.12" stroke="none" />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const gib = (b: number) => (b / 1024 ** 3).toFixed(1);

/** The little instrument cluster at the bottom of the sidebar. */
export function StatsMini() {
  const stats = useStore((s) => s.stats);
  const tps = useStore((s) => s.tps);
  const live = useStore((s) => s.liveTps);
  const chat = useStore((s) => s.engines.chat);
  if (!stats) return null;
  const g = stats.gpu;
  const speed = live || tps;
  const row = (k: string, used: number, total: number) => {
    const pct = total ? Math.min(100, (used / total) * 100) : 0;
    return (
      <div className="sm-row" title={`${k} ${pct.toFixed(0)}%`}>
        <span className="sm-k">{k}</span>
        <span className={`meter-bar ${pct >= 96 ? "hot" : ""}`}>
          <span className="meter-fill" style={{ width: `${pct}%` }} />
        </span>
        <span className="sm-v">
          {gib(used)}
          <span className="sm-of"> / {gib(total)}</span>
        </span>
      </div>
    );
  };
  return (
    <div className="stats-mini">
      {g && row("VRAM", g.mem_used, g.mem_total)}
      {row("RAM", stats.ram_used, stats.ram_total)}
      <div className="sm-foot">
        <span>GPU {g ? `${g.util.toFixed(0)}%` : "–"}</span>
        <span>CPU {stats.cpu.toFixed(0)}%</span>
        <span className="grow" />
        <span className={`sm-tps ${live ? "live" : ""}`}>{speed > 0 ? `${speed.toFixed(1)} tok/s` : chat?.gpuLayers ? `GPU ${chat.gpuLayers}` : ""}</span>
      </div>
    </div>
  );
}

export function useClickOutside<T extends HTMLElement>(onOut: () => void) {
  const ref = useRef<T>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onOut();
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [onOut]);
  return ref;
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  hint?: string;
  disabled?: boolean;
}

/**
 * Custom dropdown menu matching NiceAI's dark/light palette (avoids WebKitGTK's native KDE popup).
 * Renders its menu into `.app` via portal so it is never clipped by modals or scroll containers.
 */
export function Select<T extends string = string>({
  value,
  options,
  onChange,
  className = "",
  title,
  placeholder,
  placement = "auto",
  align = "left",
  disabled,
}: {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  className?: string;
  title?: string;
  placeholder?: string;
  placement?: "auto" | "up" | "down";
  align?: "left" | "right";
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; minWidth: number; maxHeight: number; up: boolean } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value);

  const updatePos = () => {
    const el = btnRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const gap = 5;
    const estH = Math.min(280, options.length * 32 + 12);
    const spaceBelow = window.innerHeight - r.bottom - gap - 8;
    const spaceAbove = r.top - gap - 8;
    const up = placement === "up" || (placement === "auto" && spaceBelow < estH && spaceAbove > spaceBelow);
    const minW = Math.max(r.width, 130);
    let left = align === "right" ? r.right - minW : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - minW - 8));
    setPos({
      top: up ? undefined : r.bottom + gap,
      bottom: up ? window.innerHeight - r.top + gap : undefined,
      left,
      minWidth: minW,
      maxHeight: Math.max(120, Math.min(300, up ? spaceAbove : spaceBelow)),
      up,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    updatePos();
    const idx = Math.max(0, options.findIndex((o) => o.value === value));
    setHi(idx);
  }, [open, value, options.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!btnRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        btnRef.current?.focus();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setHi((i) => (i + 1) % Math.max(1, options.length));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHi((i) => (i - 1 + Math.max(1, options.length)) % Math.max(1, options.length));
      } else if (e.key === "Home") {
        e.preventDefault();
        setHi(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setHi(Math.max(0, options.length - 1));
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const opt = options[hi];
        if (opt && !opt.disabled) {
          onChange(opt.value);
          setOpen(false);
          btnRef.current?.focus();
        }
      }
    };
    const onScroll = (e: Event) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, hi, options, onChange]);

  const portalRoot = typeof document !== "undefined" ? document.querySelector(".app") ?? document.body : null;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        title={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`cs-trigger ${open ? "open" : ""} ${className}`}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="ellipsis">{selected?.label ?? placeholder ?? value}</span>
        <ChevronDown size={13} className="cs-chev" />
      </button>
      {open && pos && portalRoot &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            className={`cs-menu ${pos.up ? "up" : ""}`}
            style={{
              top: pos.top,
              bottom: pos.bottom,
              left: pos.left,
              minWidth: pos.minWidth,
              maxHeight: pos.maxHeight,
            }}
          >
            {options.map((o, i) => {
              const isSel = o.value === value;
              return (
                <button
                  key={o.value}
                  type="button"
                  role="option"
                  aria-selected={isSel}
                  disabled={o.disabled}
                  className={`cs-opt ${isSel ? "on" : ""} ${i === hi ? "hi" : ""}`}
                  onMouseEnter={() => setHi(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    if (o.disabled) return;
                    onChange(o.value);
                    setOpen(false);
                    btnRef.current?.focus();
                  }}
                >
                  <span className="cs-opt-text">
                    <span className="ellipsis">{o.label}</span>
                    {o.hint && <span className="muted small ellipsis">{o.hint}</span>}
                  </span>
                  {isSel && <Check size={13} className="cs-check" />}
                </button>
              );
            })}
          </div>,
          portalRoot,
        )}
    </>
  );
}

export function Empty({ icon, title, text, children }: { icon: ReactNode; title: string; text?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-ic">{icon}</div>
      <h3>{title}</h3>
      {text && <p className="muted">{text}</p>}
      {children}
    </div>
  );
}
