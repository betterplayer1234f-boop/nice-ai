import { memo, useCallback, useMemo, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { api } from "../lib/api";
import { copyText } from "../lib/clipboard";
import { langExt, renderMarkdown } from "../lib/markdown";
import { useStore } from "../lib/store";
import { saveCode } from "./exporters";

interface RunOut {
  code: number | null;
  output: string;
  timed_out: boolean;
  ms: number;
}

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r(?!\n)/g, "\n");

/** Clean leading `$ ` prompts if every non-empty line is formatted as a shell transcript. */
function cleanShell(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length > 0 && nonEmpty.every((l) => /^\s*\$\s+/.test(l))) {
    return lines.map((l) => l.replace(/^\s*\$\s+/, "")).join("\n").trim();
  }
  return raw.trim();
}

/**
 * Shared Markdown renderer for Chat and Code tabs.
 * Wires Copy (via reliable native clipboard), Save, Preview, and ▶ Run (for shell/terminal blocks).
 */
export const Markdown = memo(function Markdown({
  text,
  streaming,
  cwd,
  className = "",
}: {
  text: string;
  streaming?: boolean;
  cwd?: string | null;
  className?: string;
}) {
  const html = useMemo(() => renderMarkdown(text, streaming), [text, streaming]);
  const setArtifact = useStore((s) => s.setArtifact);
  const runningRef = useRef<WeakSet<HTMLElement>>(new WeakSet());

  const onClick = useCallback(
    async (e: React.MouseEvent) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>(".code-btn");
      if (!btn) return;
      const block = btn.closest<HTMLElement>(".codeblock");
      if (!block) return;
      const rawEl = block.querySelector<HTMLTextAreaElement>("textarea.code-raw");
      const code = rawEl?.value ?? "";
      const lang = block.getAttribute("data-lang") || "";
      const act = btn.dataset.act;

      if (act === "copy") {
        const ok = await copyText(code);
        btn.textContent = ok ? "✓" : "!";
        setTimeout(() => (btn.textContent = "Copy"), 1200);
      } else if (act === "copy-out") {
        const pre = block.querySelector<HTMLElement>(".code-out-pre");
        const ok = await copyText(pre?.textContent ?? "");
        btn.textContent = ok ? "✓" : "!";
        setTimeout(() => (btn.textContent = "Copy output"), 1200);
      } else if (act === "close-out") {
        block.querySelector(".code-out")?.remove();
      } else if (act === "preview") {
        setArtifact({ code, lang: lang || "html" });
      } else if (act === "save") {
        saveCode(code, langExt(lang));
      } else if (act === "run") {
        if (runningRef.current.has(block)) return;
        const cmd = cleanShell(code);
        if (!cmd) return;
        runningRef.current.add(block);
        btn.textContent = "Running…";
        btn.setAttribute("disabled", "true");

        let outBox = block.querySelector<HTMLElement>(".code-out");
        if (!outBox) {
          outBox = document.createElement("div");
          outBox.className = "code-out";
          block.appendChild(outBox);
        }
        outBox.innerHTML = `<div class="code-out-head"><span class="muted small">Running…</span></div>`;

        try {
          const dir = cwd || (await api.homeDir());
          const r = await invoke<RunOut>("run_shell", { cwd: dir, command: cmd, timeoutSecs: 180 });
          const clean = stripAnsi(r.output || "").trim();
          const ok = r.code === 0 && !r.timed_out;
          const badge = r.timed_out ? "timeout" : r.code === 0 ? "OK" : `exit ${r.code ?? "?"}`;
          outBox.innerHTML = "";
          const head = document.createElement("div");
          head.className = "code-out-head";
          head.innerHTML = `<span class="tag ${ok ? "ok" : ""}">${badge}</span><span class="muted small">${(r.ms / 1000).toFixed(2)}s</span><span class="grow"></span><button class="code-btn" data-act="copy-out">Copy output</button><button class="code-btn" data-act="close-out">×</button>`;
          const pre = document.createElement("pre");
          pre.className = "code-out-pre";
          pre.textContent = clean || "(no output)";
          outBox.appendChild(head);
          outBox.appendChild(pre);
        } catch (err) {
          outBox.innerHTML = "";
          const head = document.createElement("div");
          head.className = "code-out-head";
          head.innerHTML = `<span class="tag">error</span><span class="grow"></span><button class="code-btn" data-act="close-out">×</button>`;
          const pre = document.createElement("pre");
          pre.className = "code-out-pre err-text";
          pre.textContent = String(err);
          outBox.appendChild(head);
          outBox.appendChild(pre);
        } finally {
          runningRef.current.delete(block);
          btn.textContent = "▶ Run";
          btn.removeAttribute("disabled");
        }
      }
    },
    [setArtifact, cwd],
  );

  return <div className={`md ${streaming ? "streaming" : ""} ${className}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
});
