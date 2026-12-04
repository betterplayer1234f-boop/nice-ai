import { db, uid, type Chunk } from "./db";
import { useStore } from "./store";

export function chunkText(text: string, size = 1200, overlap = 200): string[] {
  const clean = text.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const paras = clean.split(/\n\n/);
  const chunks: string[] = [];
  let cur = "";
  for (const p of paras) {
    if ((cur + "\n\n" + p).length > size && cur) {
      chunks.push(cur);
      cur = cur.slice(Math.max(0, cur.length - overlap)) + "\n\n" + p;
    } else {
      cur = cur ? cur + "\n\n" + p : p;
    }
    while (cur.length > size * 1.5) {
      chunks.push(cur.slice(0, size));
      cur = cur.slice(size - overlap);
    }
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}

async function embed(texts: string[]): Promise<number[][]> {
  const port = await useStore.getState().ensureAux("embed");
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += 16) {
    const batch = texts.slice(i, i + 16);
    const r = await fetch(`http://127.0.0.1:${port}/v1/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input: batch, model: "embed" }),
    });
    if (!r.ok) throw new Error(`embeddings HTTP ${r.status}`);
    const j = await r.json();
    for (const d of j.data) out.push(d.embedding);
  }
  return out;
}

export async function addDocument(kbId: string, name: string, text: string, onProgress?: (p: string) => void) {
  const pieces = chunkText(text);
  const docId = uid();
  const st = useStore.getState();
  let embs: number[][] | null = null;
  if (st.settings.embedModel) {
    try {
      onProgress?.("embedding");
      embs = await embed(pieces.map((p) => `${name}\n${p}`));
    } catch (e) {
      st.toast(`Embedding failed, using keyword search: ${e}`, "error");
    }
  }
  const chunks: Chunk[] = pieces.map((t, i) => ({ id: uid(), kbId, docId, idx: i, text: t, emb: embs?.[i] }));
  await db.transaction("rw", db.docs, db.chunks, async () => {
    await db.docs.add({ id: docId, kbId, name, chars: text.length, chunks: chunks.length, embedded: !!embs, createdAt: Date.now() });
    await db.chunks.bulkAdd(chunks);
  });
  return docId;
}

export async function reembedKb(kbId: string, onProgress?: (done: number, total: number) => void) {
  const chunks = await db.chunks.where("kbId").equals(kbId).toArray();
  const docs = new Map((await db.docs.where("kbId").equals(kbId).toArray()).map((d) => [d.id, d]));
  for (let i = 0; i < chunks.length; i += 32) {
    const part = chunks.slice(i, i + 32);
    const embs = await embed(part.map((c) => `${docs.get(c.docId)?.name ?? ""}\n${c.text}`));
    await db.transaction("rw", db.chunks, async () => {
      for (let j = 0; j < part.length; j++) await db.chunks.update(part[j].id, { emb: embs[j] });
    });
    onProgress?.(Math.min(chunks.length, i + 32), chunks.length);
  }
  for (const d of docs.values()) await db.docs.update(d.id, { embedded: true });
}

const tokenize = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1);

function bm25(query: string, chunks: Chunk[]): Map<string, number> {
  const q = [...new Set(tokenize(query))];
  const docs = chunks.map((c) => tokenize(c.text));
  const N = docs.length;
  const avg = docs.reduce((a, d) => a + d.length, 0) / Math.max(1, N);
  const df = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d)) df.set(w, (df.get(w) ?? 0) + 1);
  const scores = new Map<string, number>();
  docs.forEach((d, i) => {
    const tf = new Map<string, number>();
    for (const w of d) tf.set(w, (tf.get(w) ?? 0) + 1);
    let s = 0;
    for (const w of q) {
      const f = tf.get(w);
      if (!f) continue;
      const idf = Math.log(1 + (N - (df.get(w) ?? 0) + 0.5) / ((df.get(w) ?? 0) + 0.5));
      s += idf * ((f * 2.2) / (f + 1.2 * (0.25 + 0.75 * (d.length / avg))));
    }
    scores.set(chunks[i].id, s);
  });
  return scores;
}

const cos = (a: number[], b: number[]) => {
  let d = 0,
    na = 0,
    nb = 0;
  for (let i = 0; i < a.length; i++) {
    d += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return d / (Math.sqrt(na * nb) || 1);
};

export interface Hit {
  text: string;
  docName: string;
  score: number;
}

/** Hybrid retrieval: embeddings (if available) + BM25, fused with reciprocal rank. */
export async function retrieve(kbIds: string[], query: string, k = 6): Promise<Hit[]> {
  const chunks = await db.chunks.where("kbId").anyOf(kbIds).toArray();
  if (!chunks.length) return [];
  const docs = new Map((await db.docs.where("kbId").anyOf(kbIds).toArray()).map((d) => [d.id, d.name]));
  const ranks = new Map<string, number>();
  const kw = [...bm25(query, chunks).entries()].filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]);
  kw.forEach(([id], i) => ranks.set(id, (ranks.get(id) ?? 0) + 1 / (60 + i)));
  const withEmb = chunks.filter((c) => c.emb?.length);
  if (withEmb.length && useStore.getState().settings.embedModel) {
    try {
      const [qe] = await embed([query]);
      const sem = withEmb.map((c) => [c.id, cos(qe, c.emb!)] as const).sort((a, b) => b[1] - a[1]);
      sem.forEach(([id], i) => ranks.set(id, (ranks.get(id) ?? 0) + 1.2 / (60 + i)));
    } catch {
      /* keyword only */
    }
  }
  const byId = new Map(chunks.map((c) => [c.id, c]));
  return [...ranks.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, k)
    .map(([id, score]) => ({ text: byId.get(id)!.text, docName: docs.get(byId.get(id)!.docId) ?? "?", score }));
}
