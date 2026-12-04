import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { chatPath, db } from "../lib/db";
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";

export async function exportChatMarkdown(chatId: string) {
  const chat = await db.chats.get(chatId);
  if (!chat) return;
  const path = await chatPath(chat);
  const lines = [`# ${chat.title}`, "", `_${new Date(chat.createdAt).toLocaleString()}_`, ""];
  for (const m of path) {
    lines.push(m.role === "user" ? "## 🧑 You" : "## ✨ AI" + (m.model ? ` (${m.model})` : ""), "");
    if (m.files?.length) lines.push(...m.files.map((f) => `> 📎 ${f.name}`), "");
    lines.push(m.content, "");
  }
  const safe = chat.title.replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "chat";
  const home = await api.homeDir();
  const dest = await save({ defaultPath: `${home}/${safe}.md`, filters: [{ name: "Markdown", extensions: ["md"] }, { name: "JSON", extensions: ["json"] }] });
  if (!dest) return;
  if (dest.endsWith(".json")) {
    await api.writeText(dest, JSON.stringify({ chat, messages: await db.messages.where("chatId").equals(chatId).toArray() }, null, 2));
  } else {
    await api.writeText(dest, lines.join("\n"));
  }
  useStore.getState().toast(t("Saved") + " ✓", "success");
}

export async function exportAll() {
  const home = await api.homeDir();
  const dest = await save({ defaultPath: `${home}/niceai-backup.json`, filters: [{ name: "JSON", extensions: ["json"] }] });
  if (!dest) return;
  const data = {
    version: 1,
    exported: Date.now(),
    chats: await db.chats.toArray(),
    messages: await db.messages.toArray(),
    folders: await db.folders.toArray(),
    personas: await db.personas.toArray(),
    prompts: await db.prompts.toArray(),
    kbs: await db.kbs.toArray(),
    docs: await db.docs.toArray(),
    chunks: await db.chunks.toArray(),
  };
  await api.writeText(dest, JSON.stringify(data));
  useStore.getState().toast(t("Saved") + " ✓", "success");
}

export async function importAll(text: string) {
  const d = JSON.parse(text);
  await db.transaction("rw", [db.chats, db.messages, db.folders, db.personas, db.prompts, db.kbs, db.docs, db.chunks], async () => {
    if (d.chats) await db.chats.bulkPut(d.chats);
    if (d.messages) await db.messages.bulkPut(d.messages);
    if (d.folders) await db.folders.bulkPut(d.folders);
    if (d.personas) await db.personas.bulkPut(d.personas);
    if (d.prompts) await db.prompts.bulkPut(d.prompts);
    if (d.kbs) await db.kbs.bulkPut(d.kbs);
    if (d.docs) await db.docs.bulkPut(d.docs);
    if (d.chunks) await db.chunks.bulkPut(d.chunks);
  });
}

export async function saveCode(code: string, ext: string) {
  const home = await api.homeDir();
  const dest = await save({ defaultPath: `${home}/snippet.${ext}` });
  if (!dest) return;
  await api.writeText(dest, code);
  useStore.getState().toast(t("Saved") + " ✓", "success");
}
