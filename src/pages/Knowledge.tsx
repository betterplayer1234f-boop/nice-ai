import { useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { BookOpen, Plus, Trash2, Upload, Link2, FileText, Search, Loader2, Database, Pencil, RefreshCw } from "lucide-react";
import { db, uid } from "../lib/db";
import { useStore } from "../lib/store";
import { addDocument, reembedKb, retrieve, type Hit } from "../lib/rag";
import { fileToText } from "../lib/files";
import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { Empty } from "../components/ui";
import { askConfirm, askText } from "../components/dialogs";

export function KnowledgePage() {
  const kbs = useLiveQuery(() => db.kbs.orderBy("createdAt").toArray(), []) ?? [];
  const [sel, setSel] = useState<string | null>(null);
  const current = kbs.find((k) => k.id === sel) ?? kbs[0];
  const counts = useLiveQuery(async () => {
    const m: Record<string, number> = {};
    for (const d of await db.docs.toArray()) m[d.kbId] = (m[d.kbId] ?? 0) + 1;
    return m;
  }, []) ?? {};

  const create = async () => {
    const name = await askText(t("Name of the knowledge base"));
    if (!name) return;
    const id = uid();
    await db.kbs.add({ id, name, createdAt: Date.now() });
    setSel(id);
  };

  return (
    <div className="page">
      <div className="page-head">
        <h2>{t("Knowledge")}</h2>
        <p className="muted">{t("Give the AI your own documents. In a chat, click “Docs” to use them.")}</p>
      </div>
      <div className="page-body kb-layout">
        <div className="kb-list" hidden={kbs.length === 0}>
          <button className="btn" onClick={create}>
            <Plus size={14} /> {t("New knowledge base")}
          </button>
          {kbs.map((k) => (
            <button key={k.id} className={`nav-item ${current?.id === k.id ? "on" : ""}`} onClick={() => setSel(k.id)}>
              <BookOpen size={15} /> <span className="ellipsis">{k.name}</span>
              <span className="grow" />
              <span className="muted small">{counts[k.id] ?? 0}</span>
            </button>
          ))}
        </div>
        <div className="kb-main">
          {current ? (
            <KbView kbId={current.id} name={current.name} />
          ) : (
            <Empty icon={<BookOpen size={30} />} title={t("No knowledge bases yet")} text={t("Create one and drop in PDFs, notes, code or web pages.")}>
              <button className="btn primary" onClick={create}>
                <Plus size={14} /> {t("New knowledge base")}
              </button>
            </Empty>
          )}
        </div>
      </div>
    </div>
  );
}

function KbView({ kbId, name }: { kbId: string; name: string }) {
  const docs = useLiveQuery(() => db.docs.where("kbId").equals(kbId).toArray(), [kbId]) ?? [];
  const embedModel = useStore((s) => s.settings.embedModel);
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const addFiles = async (files: FileList | File[]) => {
    for (const f of Array.from(files)) {
      setBusy(f.name);
      try {
        const text = await fileToText(f);
        await addDocument(kbId, f.name, text, (p) => setBusy(`${f.name} – ${p}`));
      } catch (e) {
        toast(`${f.name}: ${e}`, "error");
      }
    }
    setBusy(null);
  };

  const addUrl = async () => {
    const url = await askText(t("Web page address (URL)"), "https://");
    if (!url) return;
    setBusy(url);
    try {
      const p = await api.fetchPage(url, 200000);
      await addDocument(kbId, p.title || url, `${p.title}\n${p.url}\n\n${p.text}`);
    } catch (e) {
      toast(String(e), "error");
    }
    setBusy(null);
  };

  const addNote = async () => {
    const title = await askText(t("Note title"));
    if (!title) return;
    const text = await askText(t("Note text"));
    if (!text) return;
    await addDocument(kbId, title, text);
  };

  const notEmbedded = docs.filter((d) => !d.embedded).length;

  return (
    <div
      className={`kb-view ${drag ? "drag" : ""}`}
      onDragOver={(e) => (e.preventDefault(), setDrag(true))}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDrag(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <div className="row gap mb">
        <h3 className="ellipsis">{name}</h3>
        <button
          className="icon-btn"
          onClick={async () => {
            const n = await askText(t("Name of the knowledge base"), name);
            if (n) db.kbs.update(kbId, { name: n });
          }}
        >
          <Pencil size={14} />
        </button>
        <span className="grow" />
        <button
          className="icon-btn"
          title={t("Delete knowledge base")}
          onClick={async () => {
            if (!(await askConfirm(t("Delete this knowledge base and all its documents?")))) return;
            await db.chunks.where("kbId").equals(kbId).delete();
            await db.docs.where("kbId").equals(kbId).delete();
            await db.kbs.delete(kbId);
          }}
        >
          <Trash2 size={15} />
        </button>
      </div>
      <div className="row gap mb wrap">
        <input ref={input} type="file" multiple hidden onChange={(e) => e.target.files && (addFiles(e.target.files), (e.target.value = ""))} />
        <button className="btn" onClick={() => input.current?.click()}>
          <Upload size={14} /> {t("Add files")}
        </button>
        <button className="btn" onClick={addUrl}>
          <Link2 size={14} /> {t("Add web page")}
        </button>
        <button className="btn" onClick={addNote}>
          <FileText size={14} /> {t("Add note")}
        </button>
        <span className="grow" />
        {busy && (
          <span className="muted small">
            <Loader2 size={13} className="spin" /> {busy}
          </span>
        )}
      </div>
      <div className={`kb-mode panel small ${embedModel ? "" : "warn"}`}>
        <Database size={14} />
        {embedModel ? (
          <>
            {t("Smart search by meaning is on.")}
            {notEmbedded > 0 && (
              <button
                className="btn small"
                onClick={async () => {
                  setBusy(t("Indexing…"));
                  try {
                    await reembedKb(kbId, (d, tot) => setBusy(`${t("Indexing…")} ${d}/${tot}`));
                  } catch (e) {
                    toast(String(e), "error");
                  }
                  setBusy(null);
                }}
              >
                <RefreshCw size={12} /> {t("Index")} {notEmbedded} {t("older documents")}
              </button>
            )}
          </>
        ) : (
          <>{t("Keyword search only. Install “Smart document search” in Models → Add-ons for better results.")}</>
        )}
      </div>
      <div className="list">
        {docs.map((d) => (
          <div key={d.id} className="list-row panel">
            <FileText size={15} />
            <span className="ellipsis">{d.name}</span>
            {d.embedded && <span className="tag accent">{t("smart")}</span>}
            <span className="grow" />
            <span className="muted small">
              {(d.chars / 1000).toFixed(1)}k {t("chars")} · {d.chunks} {t("parts")}
            </span>
            <button
              className="icon-btn tiny"
              onClick={async () => {
                await db.chunks.where("docId").equals(d.id).delete();
                await db.docs.delete(d.id);
              }}
            >
              <Trash2 size={13} />
            </button>
          </div>
        ))}
        {!docs.length && <div className="drop-hint panel">{t("Drop PDFs, text, markdown or code files here")}</div>}
      </div>
      {docs.length > 0 && (
        <div className="kb-test panel">
          <div className="side-search">
            <Search size={14} />
            <input
              placeholder={t("Test a search in this knowledge base…")}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={async (e) => e.key === "Enter" && q.trim() && setHits(await retrieve([kbId], q, 5))}
            />
          </div>
          {hits?.map((h, i) => (
            <div key={i} className="hit">
              <b className="small">
                [{i + 1}] {h.docName}
              </b>
              <p className="small muted">{h.text.slice(0, 400)}…</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
