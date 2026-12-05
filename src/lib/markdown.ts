import { Marked, type TokenizerAndRendererExtension } from "marked";
import hljs from "highlight.js/lib/common";
import katex from "katex";
import DOMPurify from "dompurify";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const mathBlock: TokenizerAndRendererExtension = {
  name: "mathBlock",
  level: "block",
  start: (src) => src.match(/\$\$|\\\[/)?.index,
  tokenizer(src) {
    const m = src.match(/^\$\$([\s\S]+?)\$\$/) || src.match(/^\\\[([\s\S]+?)\\\]/);
    if (m) return { type: "mathBlock", raw: m[0], text: m[1].trim() };
    return undefined;
  },
  renderer(tok) {
    try {
      return `<div class="math-block">${katex.renderToString(tok.text, { displayMode: true, throwOnError: false })}</div>`;
    } catch {
      return `<pre>${esc(tok.text)}</pre>`;
    }
  },
};

const mathInline: TokenizerAndRendererExtension = {
  name: "mathInline",
  level: "inline",
  start: (src) => src.match(/\$(?!\s)|\\\(/)?.index,
  tokenizer(src) {
    const m = src.match(/^\$(?!\s)((?:\\.|[^$\\\n])+?)\$(?!\d)/) || src.match(/^\\\(([\s\S]+?)\\\)/);
    if (m) return { type: "mathInline", raw: m[0], text: m[1] };
    return undefined;
  },
  renderer(tok) {
    try {
      return katex.renderToString(tok.text, { displayMode: false, throwOnError: false });
    } catch {
      return esc(tok.raw);
    }
  },
};

const PREVIEWABLE = new Set(["html", "svg", "xml-svg"]);
const RUNNABLE = new Set(["bash", "sh", "shell", "zsh", "fish", "console", "terminal", "shellsession"]);

const md = new Marked({ gfm: true, breaks: false });
md.use({
  extensions: [mathBlock, mathInline],
  renderer: {
    code({ text, lang }) {
      const language = (lang || "").trim().split(/\s+/)[0].toLowerCase();
      let html: string;
      try {
        html = language && hljs.getLanguage(language) ? hljs.highlight(text, { language }).value : hljs.highlightAuto(text).value;
      } catch {
        html = esc(text);
      }
      const lines = text.split("\n").length;
      const preview = PREVIEWABLE.has(language) || (language === "" && /^\s*<(!doctype|html|svg)/i.test(text));
      const runnable = RUNNABLE.has(language);
      return `<div class="codeblock" data-lang="${esc(language)}"><div class="code-head"><span class="code-lang">${esc(language || "text")}</span><span class="code-lines">${lines} lines</span><span class="grow"></span>${runnable ? `<button class="code-btn" data-act="run">▶ Run</button>` : ""}${preview ? `<button class="code-btn" data-act="preview">▶ Preview</button>` : ""}<button class="code-btn" data-act="save">Save</button><button class="code-btn" data-act="copy">Copy</button></div><pre><code class="hljs">${html}</code></pre><textarea class="code-raw" hidden>${esc(text)}</textarea></div>`;
    },
    link({ href, title, tokens }) {
      const text = this.parser.parseInline(tokens);
      return `<a href="${esc(href)}" target="_blank" rel="noreferrer"${title ? ` title="${esc(title)}"` : ""}>${text}</a>`;
    },
  },
});

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noreferrer");
  }
});

/** Close an unfinished code fence while streaming so it renders nicely. */
function closeFences(src: string) {
  const fences = src.match(/^```/gm)?.length ?? 0;
  return fences % 2 === 1 ? src + "\n```" : src;
}

export function renderMarkdown(src: string, streaming = false): string {
  const input = streaming ? closeFences(src) : src;
  const html = md.parse(input, { async: false }) as string;
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ["math", "semantics", "mrow", "mi", "mo", "mn", "msup", "msub", "mfrac", "annotation", "textarea"],
    ADD_ATTR: ["data-act", "data-lang", "hidden", "aria-hidden", "encoding"],
  });
}

export function langExt(lang: string): string {
  const map: Record<string, string> = {
    javascript: "js", typescript: "ts", python: "py", rust: "rs", html: "html", css: "css", json: "json", bash: "sh", shell: "sh",
    sh: "sh", c: "c", cpp: "cpp", "c++": "cpp", java: "java", go: "go", ruby: "rb", php: "php", markdown: "md", yaml: "yml", svg: "svg",
    tsx: "tsx", jsx: "jsx", sql: "sql", lua: "lua", kotlin: "kt", swift: "swift", csharp: "cs", "c#": "cs", toml: "toml", xml: "xml",
  };
  return map[lang] ?? (lang || "txt");
}
