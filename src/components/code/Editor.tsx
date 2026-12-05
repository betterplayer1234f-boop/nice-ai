import { useEffect, useRef } from "react";
import { EditorState, Compartment, type Extension } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, dropCursor,
  rectangularSelection, crosshairCursor, highlightSpecialChars,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting, HighlightStyle, StreamLanguage, indentUnit } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { copyText, pasteText } from "../../lib/clipboard";
import { useCode, takeJump, type Tab } from "../../lib/code";

const hl = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.operatorKeyword], color: "var(--hl-kw)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--hl-str)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--hl-num)" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: "var(--hl-com)", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.definition(tags.function(tags.variableName))], color: "var(--hl-fn)" },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.definition(tags.typeName)], color: "var(--hl-type)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--hl-prop)" },
  { tag: [tags.tagName, tags.heading], color: "var(--hl-kw)", fontWeight: "600" },
  { tag: [tags.meta, tags.processingInstruction, tags.macroName], color: "var(--hl-meta)" },
  { tag: tags.invalid, color: "var(--danger)" },
  { tag: tags.link, textDecoration: "underline" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strong, fontWeight: "bold" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--view)", color: "var(--fg)", fontSize: "0.95em" },
  ".cm-scroller": { fontFamily: "var(--mono)", lineHeight: "1.55" },
  ".cm-gutters": { backgroundColor: "var(--view)", color: "var(--muted)", border: "none", paddingRight: "4px" },
  ".cm-activeLine": { backgroundColor: "var(--hover)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--hover)", color: "var(--fg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--fg)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--accent) 35%, transparent) !important",
  },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in srgb, var(--accent) 16%, transparent)" },
  ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--accent) 25%, transparent)", outline: "none" },
  ".cm-panels": { backgroundColor: "var(--win)", color: "var(--fg)", borderColor: "var(--border)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--warn) 30%, transparent)" },
  ".cm-tooltip": { backgroundColor: "var(--view)", border: "1px solid var(--border-strong)" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--sel)", color: "var(--fg)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--btn)", border: "1px solid var(--border)", color: "var(--muted)" },
});

async function languageFor(path: string): Promise<Extension> {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  try {
    switch (ext) {
      case "js": case "mjs": case "cjs": return (await import("@codemirror/lang-javascript")).javascript();
      case "jsx": return (await import("@codemirror/lang-javascript")).javascript({ jsx: true });
      case "ts": case "mts": case "cts": return (await import("@codemirror/lang-javascript")).javascript({ typescript: true });
      case "tsx": return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true });
      case "py": case "pyw": return (await import("@codemirror/lang-python")).python();
      case "rs": return (await import("@codemirror/lang-rust")).rust();
      case "html": case "htm": case "vue": case "svelte": return (await import("@codemirror/lang-html")).html();
      case "css": case "scss": case "less": return (await import("@codemirror/lang-css")).css();
      case "json": case "jsonc": return (await import("@codemirror/lang-json")).json();
      case "md": case "markdown": return (await import("@codemirror/lang-markdown")).markdown();
      case "c": case "h": case "cpp": case "cc": case "cxx": case "hpp": case "hh": case "ino": return (await import("@codemirror/lang-cpp")).cpp();
      case "java": case "kt": case "kts": case "cs": return (await import("@codemirror/lang-java")).java();
      case "go": return (await import("@codemirror/lang-go")).go();
      case "php": return (await import("@codemirror/lang-php")).php();
      case "sql": return (await import("@codemirror/lang-sql")).sql();
      case "xml": case "svg": case "xaml": case "plist": return (await import("@codemirror/lang-xml")).xml();
      case "yml": case "yaml": return (await import("@codemirror/lang-yaml")).yaml();
      case "sh": case "bash": case "zsh": case "fish": return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell);
      case "toml": return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/toml")).toml);
      case "lua": return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/lua")).lua);
      case "rb": return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/ruby")).ruby);
      case "ini": case "cfg": case "conf": case "properties": return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/properties")).properties);
      case "gd": case "gdscript": return (await import("@codemirror/lang-python")).python();
    }
    if (name === "dockerfile") return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile);
    if (name === "makefile" || name === "cmakelists.txt") return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell);
  } catch {
    /* plain text */
  }
  return [];
}

// Keep each tab's editor state (undo history, cursor) while switching tabs.
const states = new Map<string, { state: EditorState; version: number }>();
export const forgetEditorState = (path: string) => states.delete(path);
export const currentText = (path: string) => states.get(path)?.state.doc.toString();

export function CodeEditor({ tab, onSave }: { tab: Tab; onSave: (path: string, text: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lang = useRef(new Compartment());
  const saveRef = useRef(onSave);
  saveRef.current = onSave;

  const makeState = (doc: string, path: string) =>
    EditorState.create({
      doc,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        indentUnit.of(doc.includes("\n\t") ? "\t" : "    ".slice(0, detectIndent(doc))),
        syntaxHighlighting(hl),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: (v) => (saveRef.current(path, v.state.doc.toString()), true) },
          {
            key: "Mod-c",
            run: (v) => {
              const sel = v.state.selection.ranges.map((r) => v.state.sliceDoc(r.from, r.to)).join("\n");
              if (!sel) return false;
              void copyText(sel);
              return true;
            },
          },
          {
            key: "Mod-x",
            run: (v) => {
              const sel = v.state.selection.ranges.map((r) => v.state.sliceDoc(r.from, r.to)).join("\n");
              if (!sel) return false;
              void copyText(sel);
              v.dispatch(v.state.replaceSelection(""));
              return true;
            },
          },
          {
            key: "Mod-v",
            preventDefault: true,
            run: (v) => {
              void pasteText().then((txt) => {
                if (txt) v.dispatch(v.state.replaceSelection(txt));
              });
              return true;
            },
          },
          indentWithTab,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          ...completionKeymap,
        ]),
        theme,
        lang.current.of([]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) {
            const text = u.state.doc.toString();
            useCode.setState((s) => ({
              tabs: s.tabs.map((t) => (t.path === path && t.kind === "file" ? { ...t, dirty: text !== t.content } : t)),
            }));
          }
          if (u.selectionSet || u.docChanged) {
            const r = u.state.selection.main;
            const sel = r.empty ? null : { path, from: r.from, to: r.to, text: u.state.sliceDoc(r.from, r.to) };
            const cur = useCode.getState().selection;
            if (sel?.text !== cur?.text || sel?.path !== cur?.path) useCode.setState({ selection: sel });
          }
          const e = states.get(path);
          if (e) e.state = u.state;
        }),
      ],
    });

  useEffect(() => {
    if (!host.current) return;
    view.current = new EditorView({ parent: host.current });
    return () => {
      view.current?.destroy();
      view.current = null;
    };
  }, []);

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    let entry = states.get(tab.path);
    if (!entry || entry.version !== tab.version) {
      entry = { state: makeState(tab.content, tab.path), version: tab.version };
      states.set(tab.path, entry);
    }
    v.setState(entry.state);
    languageFor(tab.path).then((ext) => {
      if (view.current === v && states.get(tab.path)?.version === tab.version) v.dispatch({ effects: lang.current.reconfigure(ext) });
    });
    const line = takeJump(tab.path);
    if (line) {
      const l = v.state.doc.line(Math.min(Math.max(1, line), v.state.doc.lines));
      v.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: "center" }) });
    }
    v.focus();
  }, [tab.path, tab.version]);

  return <div className="cm-host" ref={host} />;
}

function detectIndent(doc: string): number {
  const m = doc.match(/^( +)\S/m);
  return m ? Math.min(4, m[1].length) || 4 : 4;
}
