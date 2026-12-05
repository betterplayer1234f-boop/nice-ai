import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { copyText, pasteText } from "../../lib/clipboard";
import { t } from "../../lib/i18n";

function cssVar(name: string, el: Element) {
  return getComputedStyle(el).getPropertyValue(name).trim() || undefined;
}

export interface TerminalHandle {
  copy: () => Promise<void>;
  paste: () => Promise<void>;
  clear: () => void;
  restart: () => void;
  run: (cmd: string) => void;
  focus: () => void;
}

export const TerminalPanel = forwardRef<TerminalHandle, { cwd: string; id?: string }>(function TerminalPanel({ cwd, id = "main" }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [nonce, setNonce] = useState(0);
  const [ctx, setCtx] = useState<{ x: number; y: number; hasSel: boolean } | null>(null);
  const ctxRef = useRef<HTMLDivElement>(null);

  const doCopy = async () => {
    const term = termRef.current;
    if (!term) return;
    const sel = term.getSelection();
    if (sel) {
      await copyText(sel);
      term.clearSelection();
    }
    term.focus();
  };

  const doPaste = async () => {
    const term = termRef.current;
    if (!term) return;
    const txt = await pasteText();
    if (txt) term.paste(txt);
    term.focus();
  };

  useImperativeHandle(
    ref,
    () => ({
      copy: doCopy,
      paste: doPaste,
      clear: () => {
        termRef.current?.clear();
        termRef.current?.focus();
      },
      restart: () => setNonce((n) => n + 1),
      run: (cmd: string) => {
        invoke("term_write", { id, data: cmd.endsWith("\n") ? cmd : cmd + "\n" }).catch(() => {});
        termRef.current?.focus();
      },
      focus: () => termRef.current?.focus(),
    }),
    [id],
  );

  useEffect(() => {
    if (!ctx) return;
    const close = (e: MouseEvent) => {
      if (!ctxRef.current?.contains(e.target as Node)) setCtx(null);
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && setCtx(null);
    window.addEventListener("mousedown", close, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", close, true);
      window.removeEventListener("keydown", key);
    };
  }, [ctx]);

  useEffect(() => {
    const el = host.current!;
    const app = document.querySelector(".app")!;
    const term = new XTerm({
      fontFamily: cssVar("--mono", app) ?? "monospace",
      fontSize: 13,
      cursorBlink: false,
      scrollback: 5000,
      allowProposedApi: false,
      theme: {
        background: cssVar("--view", app),
        foreground: cssVar("--fg", app),
        cursor: cssVar("--fg", app),
        selectionBackground: "rgba(" + (cssVar("--accent-rgb", app) ?? "61,174,233") + ",0.35)",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    // Reliable Copy & Paste in Linux WebKitGTK (Ctrl+Shift+C/V, Ctrl+V, Ctrl+C when selection exists)
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== "keydown") return true;
      const k = ev.key.toLowerCase();
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && ev.shiftKey && k === "c") {
        ev.preventDefault();
        if (term.hasSelection()) {
          void copyText(term.getSelection());
          term.clearSelection();
        }
        return false;
      }
      if (mod && !ev.shiftKey && k === "c" && term.hasSelection()) {
        ev.preventDefault();
        void copyText(term.getSelection());
        term.clearSelection();
        return false;
      }
      if (mod && (k === "v")) {
        ev.preventDefault();
        void pasteText().then((txt) => {
          if (txt) term.paste(txt);
        });
        return false;
      }
      return true;
    });

    // Middle-click paste (standard Linux terminal behavior)
    const onAux = (e: MouseEvent) => {
      if (e.button === 1) {
        e.preventDefault();
        void pasteText().then((txt) => {
          if (txt) term.paste(txt);
        });
      }
    };
    el.addEventListener("auxclick", onAux);

    let alive = true;
    const unlisteners: Promise<() => void>[] = [
      listen<{ id: string; data: string }>("term-data", (e) => {
        if (e.payload.id === id) term.write(e.payload.data);
      }),
      listen<{ id: string }>("term-exit", (e) => {
        if (e.payload.id === id && alive) term.write("\r\n\x1b[2m[process ended – click Restart]\x1b[0m\r\n");
      }),
    ];
    invoke("term_open", { id, cwd, cols: term.cols, rows: term.rows }).catch((e) => term.write(`\x1b[31m${e}\x1b[0m\r\n`));
    const sub = term.onData((d) => invoke("term_write", { id, data: d }).catch(() => {}));
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        invoke("term_resize", { id, cols: term.cols, rows: term.rows }).catch(() => {});
      } catch {
        /* hidden */
      }
    });
    ro.observe(el);
    return () => {
      alive = false;
      el.removeEventListener("auxclick", onAux);
      ro.disconnect();
      sub.dispose();
      unlisteners.forEach((u) => u.then((f) => f()));
      invoke("term_close", { id }).catch(() => {});
      term.dispose();
      if (termRef.current === term) termRef.current = null;
    };
  }, [cwd, id, nonce]);

  const portalRoot = typeof document !== "undefined" ? document.querySelector(".app") ?? document.body : null;

  return (
    <>
      <div
        className="term-host"
        ref={host}
        onContextMenu={(e) => {
          e.preventDefault();
          const x = Math.min(e.clientX, window.innerWidth - 180);
          const y = Math.min(e.clientY, window.innerHeight - 190);
          setCtx({ x: Math.max(8, x), y: Math.max(8, y), hasSel: !!termRef.current?.hasSelection() });
        }}
      />
      {ctx && portalRoot &&
        createPortal(
          <div ref={ctxRef} className="cs-menu term-ctx" style={{ top: ctx.y, left: ctx.x, minWidth: 164 }}>
            <button
              type="button"
              className="cs-opt"
              disabled={!ctx.hasSel}
              onClick={() => {
                setCtx(null);
                void doCopy();
              }}
            >
              <span>{t("Copy")}</span>
              <kbd>Ctrl+Shift+C</kbd>
            </button>
            <button
              type="button"
              className="cs-opt"
              onClick={() => {
                setCtx(null);
                void doPaste();
              }}
            >
              <span>{t("Paste")}</span>
              <kbd>Ctrl+Shift+V</kbd>
            </button>
            <button
              type="button"
              className="cs-opt"
              onClick={() => {
                setCtx(null);
                termRef.current?.selectAll();
                termRef.current?.focus();
              }}
            >
              <span>{t("Select all")}</span>
            </button>
            <div className="menu-sep" />
            <button
              type="button"
              className="cs-opt"
              onClick={() => {
                setCtx(null);
                termRef.current?.clear();
                termRef.current?.focus();
              }}
            >
              <span>{t("Clear")}</span>
            </button>
            <button
              type="button"
              className="cs-opt"
              onClick={() => {
                setCtx(null);
                setNonce((n) => n + 1);
              }}
            >
              <span>{t("Restart")}</span>
            </button>
          </div>,
          portalRoot,
        )}
    </>
  );
});
