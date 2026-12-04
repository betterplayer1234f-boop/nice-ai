import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

function cssVar(name: string, el: Element) {
  return getComputedStyle(el).getPropertyValue(name).trim() || undefined;
}

export function TerminalPanel({ cwd, id = "main" }: { cwd: string; id?: string }) {
  const host = useRef<HTMLDivElement>(null);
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
      ro.disconnect();
      sub.dispose();
      unlisteners.forEach((u) => u.then((f) => f()));
      invoke("term_close", { id }).catch(() => {});
      term.dispose();
    };
  }, [cwd, id]);
  return <div className="term-host" ref={host} />;
}
