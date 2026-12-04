import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  MessageSquarePlus, MessageSquare, Boxes, BookOpen, Settings, Search, Pin, PinOff, Folder, FolderPlus, Trash2, Pencil,
  ChevronRight, MoreHorizontal, Download, FolderInput, Code2, PanelLeftClose, Command, Aperture,
} from "lucide-react";
import { db, deleteChat, uid, type Chat } from "../lib/db";
import { useStore, type Page } from "../lib/store";
import { t } from "../lib/i18n";
import { Glide, StatsMini, useClickOutside } from "./ui";
import { exportChatMarkdown } from "./exporters";
import { askConfirm, askText } from "./dialogs";

function groupLabel(ts: number) {
  const d = new Date(ts);
  const now = new Date();
  const day = 86400000;
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= startToday) return t("Today");
  if (ts >= startToday - day) return t("Yesterday");
  if (ts >= startToday - 7 * day) return t("Previous 7 days");
  if (ts >= startToday - 30 * day) return t("Previous 30 days");
  return d.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

const MAIN: Page[] = ["chat", "code", "create"];

export function Sidebar() {
  const page = useStore((s) => s.page);
  const setPage = useStore((s) => s.setPage);
  const chatId = useStore((s) => s.chatId);
  const setChatId = useStore((s) => s.setChatId);
  const [q, setQ] = useState("");
  const chats = useLiveQuery(() => db.chats.orderBy("updatedAt").reverse().toArray(), []) ?? [];
  const folders = useLiveQuery(() => db.folders.orderBy("createdAt").toArray(), []) ?? [];
  const searchHits = useLiveQuery(async () => {
    if (q.trim().length < 2) return null;
    const ql = q.toLowerCase();
    const ids = new Set<string>();
    await db.messages.filter((m) => m.content.toLowerCase().includes(ql)).each((m) => {
      ids.add(m.chatId);
    });
    return ids;
  }, [q]);

  const filtered = useMemo(() => {
    if (!q.trim()) return chats;
    const ql = q.toLowerCase();
    return chats.filter((c) => c.title.toLowerCase().includes(ql) || searchHits?.has(c.id));
  }, [chats, q, searchHits]);

  const pinned = filtered.filter((c) => c.pinned);
  const inFolder = (fid: string) => filtered.filter((c) => c.folderId === fid && !c.pinned);
  const loose = filtered.filter((c) => !c.pinned && !c.folderId);
  const groups: [string, Chat[]][] = [];
  for (const c of loose) {
    const g = groupLabel(c.updatedAt);
    const last = groups[groups.length - 1];
    if (last && last[0] === g) last[1].push(c);
    else groups.push([g, [c]]);
  }

  const nav: { p: Page; icon: typeof MessageSquare; label: string }[] = [
    { p: "chat", icon: MessageSquare, label: t("Chat") },
    { p: "code", icon: Code2, label: t("Code") },
    { p: "create", icon: Aperture, label: t("Create") },
    { p: "models", icon: Boxes, label: t("Models") },
    { p: "knowledge", icon: BookOpen, label: t("Knowledge") },
    { p: "settings", icon: Settings, label: t("Settings") },
  ];

  const showStats = useStore((s) => s.settings.showStats);
  const newFolder = async () => {
    const name = await askText(t("Folder name"));
    if (name) await db.folders.add({ id: uid(), name, createdAt: Date.now(), open: true });
  };
  if (page === "code") {
    return (
      <aside className="sidebar rail">
        <Glide as="nav" className="rail-nav">
          {nav.map((n) => (
            <button key={n.p} className={`nav-item ${page === n.p ? "on" : ""}`} title={n.label} onClick={() => setPage(n.p)}>
              <n.icon size={17} />
            </button>
          ))}
        </Glide>
      </aside>
    );
  }

  return (
    <aside className="sidebar">
      <div className="side-top">
        <span className="brand">
          <span className="brand-mark" aria-hidden>
            <i />
            <i />
            <i />
            <i />
          </span>
          <span>
            Nice<span className="brand-ai">AI</span>
          </span>
        </span>
        <span className="grow" />
        <button className="icon-btn" title={`${t("Search or run a command")} (Ctrl+K)`} onClick={() => useStore.getState().setPalette(true)}>
          <Command size={15} />
        </button>
        <button className="icon-btn" title={`${t("Toggle sidebar")} (Ctrl+B)`} onClick={() => useStore.getState().toggleSidebar()}>
          <PanelLeftClose size={15} />
        </button>
      </div>
      <Glide as="nav" className="modes">
        {nav.filter((n) => MAIN.includes(n.p)).map((n) => (
          <button key={n.p} className={page === n.p ? "on" : ""} onClick={() => setPage(n.p)}>
            {n.label}
          </button>
        ))}
      </Glide>
      <button className="btn new-chat" onClick={() => setChatId(null)}>
        <MessageSquarePlus size={15} /> {t("New chat")} <kbd>Ctrl N</kbd>
      </button>
      <div className="row gap side-search-row">
        <div className="side-search grow">
          <Search size={14} />
          <input placeholder={t("Search chats…")} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <button className="icon-btn" title={t("New folder")} onClick={newFolder}>
          <FolderPlus size={15} />
        </button>
      </div>
      <div className="chat-list">
        {pinned.length > 0 && (
          <>
            <div className="group-label">
              <Pin size={11} /> {t("Pinned")}
            </div>
            {pinned.map((c) => (
              <ChatRow key={c.id} chat={c} active={c.id === chatId} folders={folders} />
            ))}
          </>
        )}
        {folders.length > 0 && <div className="group-label">{t("Folders")}</div>}
        {folders.map((f) => (
          <div key={f.id} className="folder">
            <div className="folder-row" onClick={() => db.folders.update(f.id, { open: !f.open })}>
              <ChevronRight size={13} className={`chev ${f.open ? "open" : ""}`} />
              <Folder size={13} />
              <span className="ellipsis">{f.name}</span>
              <span className="muted small">{inFolder(f.id).length}</span>
              <span className="grow" />
              <button
                className="icon-btn tiny hover-only"
                onClick={async (e) => {
                  e.stopPropagation();
                  const name = await askText(t("Folder name"), f.name);
                  if (name) db.folders.update(f.id, { name });
                }}
              >
                <Pencil size={12} />
              </button>
              <button
                className="icon-btn tiny hover-only"
                onClick={async (e) => {
                  e.stopPropagation();
                  if (!(await askConfirm(t("Delete folder? Chats stay.")))) return;
                  await db.chats.where("folderId").equals(f.id).modify({ folderId: null });
                  await db.folders.delete(f.id);
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
            {f.open && inFolder(f.id).map((c) => <ChatRow key={c.id} chat={c} active={c.id === chatId} folders={folders} indent />)}
          </div>
        ))}
        {groups.map(([g, list]) => (
          <div key={g}>
            <div className="group-label">{g}</div>
            {list.map((c) => (
              <ChatRow key={c.id} chat={c} active={c.id === chatId} folders={folders} />
            ))}
          </div>
        ))}
        {!chats.length && <div className="muted small pad">{t("No chats yet. Say hi!")}</div>}
      </div>
      <Glide as="nav" className="nav nav-foot">
        {nav.filter((n) => !MAIN.includes(n.p)).map((n) => (
          <button key={n.p} className={`nav-item ${page === n.p ? "on" : ""}`} onClick={() => setPage(n.p)} title={n.label}>
            <n.icon size={15} />
            <span>{n.label}</span>
          </button>
        ))}
      </Glide>
      {showStats && <StatsMini />}
    </aside>
  );
}

function ChatRow({ chat, active, folders, indent }: { chat: Chat; active: boolean; folders: { id: string; name: string }[]; indent?: boolean }) {
  const setChatId = useStore((s) => s.setChatId);
  const [menu, setMenu] = useState(false);
  const [edit, setEdit] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const ref = useClickOutside<HTMLDivElement>(() => setMenu(false));
  return (
    <div className={`chat-row ${active ? "on" : ""} ${indent ? "indent" : ""}`} onClick={() => !edit && setChatId(chat.id)}>
      {edit ? (
        <input
          autoFocus
          className="row-edit"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={() => {
            db.chats.update(chat.id, { title: title.trim() || chat.title });
            setEdit(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") setEdit(false);
          }}
        />
      ) : (
        <span className="ellipsis" onDoubleClick={() => setEdit(true)}>
          {chat.title}
        </span>
      )}
      <div ref={ref} className="row-menu-wrap">
        <button
          className="icon-btn tiny hover-only"
          onClick={(e) => {
            e.stopPropagation();
            setMenu(!menu);
          }}
        >
          <MoreHorizontal size={14} />
        </button>
        {menu && (
          <div className="menu panel" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => (setEdit(true), setMenu(false))}>
              <Pencil size={13} /> {t("Rename")}
            </button>
            <button onClick={() => (db.chats.update(chat.id, { pinned: !chat.pinned }), setMenu(false))}>
              {chat.pinned ? <PinOff size={13} /> : <Pin size={13} />} {chat.pinned ? t("Unpin") : t("Pin")}
            </button>
            {folders.length > 0 && <div className="menu-sep">{t("Move to folder")}</div>}
            {folders.map((f) => (
              <button key={f.id} onClick={() => (db.chats.update(chat.id, { folderId: f.id }), setMenu(false))}>
                <FolderInput size={13} /> {f.name}
              </button>
            ))}
            {chat.folderId && (
              <button onClick={() => (db.chats.update(chat.id, { folderId: null }), setMenu(false))}>
                <FolderInput size={13} /> {t("Remove from folder")}
              </button>
            )}
            <div className="menu-sep" />
            <button onClick={() => (exportChatMarkdown(chat.id), setMenu(false))}>
              <Download size={13} /> {t("Export")}
            </button>
            <button
              className="danger"
              onClick={async () => {
                setMenu(false);
                if (!(await askConfirm(t("Delete this chat?")))) return;
                await deleteChat(chat.id);
                if (useStore.getState().chatId === chat.id) useStore.getState().setChatId(null);
              }}
            >
              <Trash2 size={13} /> {t("Delete")}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
