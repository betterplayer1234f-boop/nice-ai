import { useMemo, useState } from "react";
import { X, Code2, Eye, RotateCw, Download, Maximize2, Minimize2 } from "lucide-react";
import hljs from "highlight.js/lib/common";
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { saveCode } from "./exporters";
import { SegBox } from "./ui";

export function ArtifactPanel() {
  const art = useStore((s) => s.artifact)!;
  const setArtifact = useStore((s) => s.setArtifact);
  const [tab, setTab] = useState<"preview" | "code">("preview");
  const [key, setKey] = useState(0);
  const [big, setBig] = useState(false);
  const doc = useMemo(() => {
    if (art.lang === "svg" || /^\s*<svg/i.test(art.code)) {
      return `<!doctype html><html><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${art.code}</body></html>`;
    }
    return art.code;
  }, [art]);
  const highlighted = useMemo(() => {
    try {
      return hljs.highlight(art.code, { language: art.lang === "svg" ? "xml" : art.lang || "html" }).value;
    } catch {
      return hljs.highlightAuto(art.code).value;
    }
  }, [art]);
  return (
    <aside className={`artifact panel ${big ? "big" : ""}`}>
      <div className="art-head">
        <SegBox>
          <button className={tab === "preview" ? "on" : ""} onClick={() => setTab("preview")}>
            <Eye size={13} /> {t("Preview")}
          </button>
          <button className={tab === "code" ? "on" : ""} onClick={() => setTab("code")}>
            <Code2 size={13} /> {t("Code")}
          </button>
        </SegBox>
        <div className="grow" />
        <button className="icon-btn" title={t("Reload")} onClick={() => setKey((k) => k + 1)}>
          <RotateCw size={15} />
        </button>
        <button className="icon-btn" title={t("Save")} onClick={() => saveCode(art.code, art.lang === "svg" ? "svg" : "html")}>
          <Download size={15} />
        </button>
        <button className="icon-btn" onClick={() => setBig(!big)}>
          {big ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </button>
        <button className="icon-btn" onClick={() => setArtifact(null)}>
          <X size={16} />
        </button>
      </div>
      {tab === "preview" ? (
        <iframe key={key} className="art-frame" sandbox="allow-scripts allow-modals allow-forms allow-popups" srcDoc={doc} title="preview" />
      ) : (
        <pre className="art-code">
          <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} />
        </pre>
      )}
    </aside>
  );
}
