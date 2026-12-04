import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

export async function pdfToText(data: ArrayBuffer): Promise<string> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let last = -1;
    let line = "";
    const lines: string[] = [];
    for (const it of tc.items as { str: string; transform: number[]; hasEOL?: boolean }[]) {
      const y = Math.round(it.transform?.[5] ?? 0);
      if (last !== -1 && Math.abs(y - last) > 2) {
        lines.push(line);
        line = "";
      }
      line += it.str;
      if (it.hasEOL) {
        lines.push(line);
        line = "";
      }
      last = y;
    }
    if (line) lines.push(line);
    pages.push(`--- Page ${i} ---\n` + lines.join("\n"));
  }
  return pages.join("\n\n");
}

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|scss|js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|kt|c|h|cpp|hpp|cs|rb|php|lua|sh|bash|zsh|fish|toml|ya?ml|ini|cfg|conf|log|sql|swift|dart|r|m|vue|svelte|tex|srt|vtt|gd|cfg|properties|gradle|cmake|makefile|dockerfile)$/i;

export function isImage(f: File) {
  return f.type.startsWith("image/");
}

export async function fileToText(f: File): Promise<string> {
  if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) return pdfToText(await f.arrayBuffer());
  if (f.type.startsWith("text/") || TEXT_EXT.test(f.name) || f.type === "application/json") return f.text();
  // try as text anyway; reject binary
  const t = await f.text();
  const bad = (t.slice(0, 2000).match(/[\u0000-\u0008\u000e-\u001f]/g) ?? []).length;
  if (bad > 10) throw new Error(`${f.name}: unsupported binary file`);
  return t;
}

export async function imageToDataUrl(f: File | Blob, maxSide = 1536): Promise<string> {
  const url = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * scale);
    c.height = Math.round(img.height * scale);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.9);
  } finally {
    URL.revokeObjectURL(url);
  }
}
