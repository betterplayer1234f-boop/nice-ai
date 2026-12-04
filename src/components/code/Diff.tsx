import { useMemo, useState } from "react";
import { diffLines } from "diff";

interface Row {
  t: "ctx" | "add" | "del" | "gap";
  a?: number;
  b?: number;
  text: string;
}

/** Unified diff between two texts with collapsed unchanged parts. */
export function TextDiff({ before, after, context = 3, maxRows = 400 }: { before: string; after: string; context?: number; maxRows?: number }) {
  const [all, setAll] = useState(false);
  const rows = useMemo(() => {
    const out: Row[] = [];
    let a = 1;
    let b = 1;
    for (const part of diffLines(before, after)) {
      const lines = part.value.replace(/\n$/, "").split("\n");
      for (const line of lines) {
        if (part.added) out.push({ t: "add", b: b++, text: line });
        else if (part.removed) out.push({ t: "del", a: a++, text: line });
        else out.push({ t: "ctx", a: a++, b: b++, text: line });
      }
    }
    // collapse long unchanged runs
    const keep = out.map((r) => r.t !== "ctx");
    const near = out.map((_, i) => {
      for (let k = Math.max(0, i - context); k <= Math.min(out.length - 1, i + context); k++) if (keep[k]) return true;
      return false;
    });
    const res: Row[] = [];
    let skipped = 0;
    out.forEach((r, i) => {
      if (near[i]) {
        if (skipped) res.push({ t: "gap", text: `… ${skipped} unchanged lines` });
        skipped = 0;
        res.push(r);
      } else skipped++;
    });
    if (skipped) res.push({ t: "gap", text: `… ${skipped} unchanged lines` });
    return res;
  }, [before, after, context]);
  const adds = rows.filter((r) => r.t === "add").length;
  const dels = rows.filter((r) => r.t === "del").length;
  const shown = all ? rows : rows.slice(0, maxRows);
  return (
    <div className="diff">
      <div className="diff-stat">
        <span className="add-txt">+{adds}</span> <span className="del-txt">−{dels}</span>
      </div>
      <div className="diff-body">
        {shown.map((r, i) =>
          r.t === "gap" ? (
            <div key={i} className="diff-gap">
              {r.text}
            </div>
          ) : (
            <div key={i} className={`diff-line ${r.t}`}>
              <span className="ln">{r.a ?? ""}</span>
              <span className="ln">{r.b ?? ""}</span>
              <span className="sign">{r.t === "add" ? "+" : r.t === "del" ? "−" : " "}</span>
              <span className="code">{r.text || " "}</span>
            </div>
          ),
        )}
        {!all && rows.length > maxRows && (
          <button className="diff-gap more" onClick={() => setAll(true)}>
            … show {rows.length - maxRows} more lines
          </button>
        )}
      </div>
    </div>
  );
}

/** Colored output of `git diff`. */
export function GitDiffView({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="diff git-diff">
      <div className="diff-body">
        {lines.map((l, i) => {
          const cls = l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index ")
            ? "meta"
            : l.startsWith("@@")
              ? "hunk"
              : l.startsWith("+")
                ? "add"
                : l.startsWith("-")
                  ? "del"
                  : "ctx";
          return (
            <div key={i} className={`diff-line ${cls}`}>
              <span className="code">{l || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
