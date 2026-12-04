// PC access for the assistant (Chat + Code tab): tools, permission checks and execution.
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useStore } from "./store";
import { imageToDataUrl } from "./files";
import type { ToolDef } from "./tools";

/* ---------------- permissions ---------------- */

export type PcCategory = "read" | "look" | "open" | "media" | "change" | "run" | "control";
export type PcMode = "ask_all" | "ask_risky" | "auto";

/** What "ask for risky things" lets through without asking. */
const SAFE_IN_RISKY: PcCategory[] = ["read", "media"];

export const CATEGORY_LABEL: Record<PcCategory, { en: string; de: string }> = {
  read: { en: "read files & info", de: "Dateien & Infos lesen" },
  look: { en: "screenshots", de: "Bildschirmfotos" },
  open: { en: "open apps & links", de: "Apps & Links öffnen" },
  media: { en: "media, volume & notifications", de: "Medien, Lautstärke & Hinweise" },
  change: { en: "change files & settings", de: "Dateien & Einstellungen ändern" },
  run: { en: "run commands", de: "Befehle ausführen" },
  control: { en: "mouse & keyboard", de: "Maus & Tastatur" },
};

export interface PcRequest {
  id: number;
  category: PcCategory;
  title: string;
  detail: string;
  resolve: (ok: boolean) => void;
}

export const usePc = create<{ pending: PcRequest[]; sessionAllowed: PcCategory[] }>(() => ({ pending: [], sessionAllowed: [] }));

let reqId = 1;

function needsAsk(cat: PcCategory): boolean {
  const mode = useStore.getState().settings.pcMode;
  if (usePc.getState().sessionAllowed.includes(cat)) return false;
  if (mode === "auto") return false;
  if (mode === "ask_risky") return !SAFE_IN_RISKY.includes(cat);
  return true;
}

async function permit(cat: PcCategory, title: string, detail: string, signal?: AbortSignal): Promise<boolean> {
  if (!needsAsk(cat)) return true;
  return new Promise<boolean>((resolve) => {
    const id = reqId++;
    const done = (ok: boolean) => {
      usePc.setState((s) => ({ pending: s.pending.filter((p) => p.id !== id) }));
      resolve(ok);
    };
    signal?.addEventListener("abort", () => done(false));
    usePc.setState((s) => ({ pending: [...s.pending, { id, category: cat, title, detail, resolve: done }] }));
  });
}

export function answerPc(id: number, ok: boolean, always = false) {
  const r = usePc.getState().pending.find((p) => p.id === id);
  if (!r) return;
  if (ok && always) usePc.setState((s) => ({ sessionAllowed: [...new Set([...s.sessionAllowed, r.category])] }));
  r.resolve(ok);
}

/* ---------------- tools ---------------- */

const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolDef => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

export const PC_TOOLS: ToolDef[] = [
  fn("pc_run", "Run a shell command (bash) on the user's PC. Use for anything a terminal can do: start programs, scripts, git, package queries, file operations (mv, cp, rm, mkdir), etc. Not interactive. No sudo (it would hang).", {
    command: { type: "string" },
    cwd: { type: "string", description: "working folder, default: home" },
    timeout_seconds: { type: "integer" },
  }, ["command"]),
  fn("pc_list", "List a folder anywhere on the PC (~ = home).", { path: { type: "string" } }, ["path"]),
  fn("pc_read", "Read a text file anywhere on the PC. Use start_line/end_line for big files.", { path: { type: "string" }, start_line: { type: "integer" }, end_line: { type: "integer" } }, ["path"]),
  fn("pc_write", "Create or overwrite a text file inside the user's home folder.", { path: { type: "string" }, content: { type: "string" } }, ["path", "content"]),
  fn("pc_open", "Open something with its default app: a website URL, a file, a folder, or start an app by name (e.g. 'dolphin', 'konsole', 'zen', 'spotify', 'systemsettings'). To open an app with a file/folder, put the app name first, e.g. 'dolphin ~/Downloads'.", { target: { type: "string" } }, ["target"]),
  fn("pc_media", "Control media and sound: play_pause, next, previous, stop, volume_up, volume_down, mute, set_volume (value 0-100).", {
    action: { type: "string", enum: ["play_pause", "next", "previous", "stop", "volume_up", "volume_down", "mute", "set_volume"] },
    value: { type: "integer" },
  }, ["action"]),
  fn("pc_notify", "Show a desktop notification.", { title: { type: "string" }, body: { type: "string" } }, ["title"]),
  fn("pc_clipboard", "Read (get) or write (set) the clipboard.", { action: { type: "string", enum: ["get", "set"] }, text: { type: "string" } }, ["action"]),
  fn("pc_screenshot", "Take a screenshot of the whole screen and look at it. Use it to see what is on the screen before clicking.", {}),
  fn("pc_system_info", "Get system info: OS, CPU, RAM, GPU, disks, uptime, top processes.", {}),
  fn("pc_kde", "Change KDE Plasma settings: dark_mode, light_mode, color_scheme (value = scheme name), wallpaper (value = image path), brightness (value 0-100), night_light_on, night_light_off, open_settings (value = module, e.g. kcm_colors, kcm_wallpaper, kcm_pulseaudio).", {
    action: { type: "string", enum: ["dark_mode", "light_mode", "color_scheme", "wallpaper", "brightness", "night_light_on", "night_light_off", "open_settings"] },
    value: { type: "string" },
  }, ["action"]),
  fn("pc_mouse", "Move or click the mouse. x/y are pixel coordinates IN THE LAST SCREENSHOT you took (take one first). Actions: move, click, double_click, right_click, middle_click, scroll (amount: negative = down).", {
    action: { type: "string", enum: ["move", "click", "double_click", "right_click", "middle_click", "scroll"] },
    x: { type: "integer" },
    y: { type: "integer" },
    amount: { type: "integer" },
  }, ["action"]),
  fn("pc_keyboard", "Use the keyboard: action 'keys' presses a shortcut (e.g. 'ctrl+c', 'alt+tab', 'enter', 'super', 'ctrl+shift+t'); action 'type' writes text (set terminal=true when typing into a terminal).", {
    action: { type: "string", enum: ["keys", "type"] },
    keys: { type: "string" },
    text: { type: "string" },
    terminal: { type: "boolean" },
  }, ["action"]),
];

export function pcSystemPrompt(): string {
  const scr = lastScreen;
  return `\n\nYou HAVE access to the user's computer (Arch Linux, KDE Plasma 6 on Wayland, German keyboard) through the pc_* tools. Never say you cannot access or see the system — use a tool to find out (e.g. pc_system_info, pc_run, pc_screenshot). The user approves risky actions; if a tool says the user declined, accept it and continue or ask.
- Prefer pc_run / pc_open over clicking. Use pc_screenshot + pc_mouse/pc_keyboard only for things that need the GUI.
- Before clicking, take a screenshot and give coordinates in that screenshot's pixels.${scr ? ` (screen is ${scr.w}×${scr.h})` : ""}
- The user's home folder is ${homeDir} (Downloads: ${homeDir}/Downloads). Use real paths, never guess a user name.
- Never use sudo. Never delete files the user did not ask to delete.`;
}

/* ---------------- execution ---------------- */

interface RunResult {
  code: number | null;
  output: string;
  timed_out: boolean;
}
const sh = (command: string, cwd = "~", timeoutSecs = 120) => invoke<RunResult>("run_shell", { cwd, command, timeoutSecs });
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

let lastScreen: { w: number; h: number } | null = null;
let homeDir = "~";
invoke<string>("home_dir").then((h) => (homeDir = h)).catch(() => {});
let shotScale = 1; // real px per screenshot px

export interface PcResult {
  text: string;
  image?: string; // data url for the model + UI
  summary: string;
  denied?: boolean;
}

function de() {
  return useStore.getState().settings.lang === "de";
}

export async function runPcTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<PcResult> {
  const s = (k: string) => String(args[k] ?? "");
  const n = (k: string) => (args[k] === undefined || args[k] === null || args[k] === "" ? undefined : Number(args[k]));
  const deny = (what: string): PcResult => ({
    text: "The user DECLINED this action. Do not try it again in another way; ask the user or continue without it.",
    summary: (de() ? "Abgelehnt: " : "Declined: ") + what,
    denied: true,
  });
  switch (name) {
    case "pc_run": {
      const cmd = s("command");
      const cwd = s("cwd") || "~";
      if (!(await permit("run", de() ? "Befehl ausführen" : "Run command", `${cmd}\n(in ${cwd})`, signal))) return deny(cmd);
      const r = await sh(cmd, cwd, n("timeout_seconds") ?? 120);
      const out = r.output.length > 8000 ? "…" + r.output.slice(-8000) : r.output;
      return { text: `exit code: ${r.timed_out ? "timeout" : r.code}\n${out || "(no output)"}`, summary: `$ ${cmd}` };
    }
    case "pc_list": {
      const p = s("path") || "~";
      if (!(await permit("read", de() ? "Ordner ansehen" : "List folder", p, signal))) return deny(p);
      const list = await invoke<{ name: string; dir: boolean; size: number }[]>("pc_list", { path: p });
      return { text: list.map((e) => (e.dir ? `${e.name}/` : `${e.name}  (${e.size} B)`)).join("\n") || "(empty)", summary: `Listed ${p} (${list.length})` };
    }
    case "pc_read": {
      const p = s("path");
      if (!(await permit("read", de() ? "Datei lesen" : "Read file", p, signal))) return deny(p);
      const text = await invoke<string>("pc_read", { path: p });
      const lines = text.split("\n");
      const a = Math.max(1, n("start_line") ?? 1);
      const b = Math.min(lines.length, n("end_line") ?? a + 499);
      let out = lines.slice(a - 1, b).map((l, i) => `${String(a + i).padStart(4)}  ${l}`).join("\n");
      if (b < lines.length) out += `\n… (${lines.length - b} more lines; use start_line=${b + 1})`;
      return { text: out, summary: `Read ${p} (${lines.length} lines)` };
    }
    case "pc_write": {
      const p = s("path");
      const content = s("content");
      const preview = content.split("\n").slice(0, 12).join("\n") + (content.split("\n").length > 12 ? "\n…" : "");
      if (!(await permit("change", de() ? "Datei schreiben" : "Write file", `${p}\n\n${preview}`, signal))) return deny(p);
      const full = await invoke<string>("pc_write", { path: p, contents: content });
      return { text: `Wrote ${full} (${content.length} chars).`, summary: `Wrote ${p}` };
    }
    case "pc_open": {
      const t = s("target");
      if (!(await permit("open", de() ? "Öffnen" : "Open", t, signal))) return deny(t);
      const withArg = t.match(/^([\w.+-]+)\s+(.+)$/);
      if (withArg && !/^[a-z]+:\/\//i.test(t)) {
        // "app path-or-url": start the app with that argument
        const arg = withArg[2].replace(/^~(?=\/|$)/, homeDir).replace(/^\/home\/user(?=\/|$)/, homeDir);
        const r = await sh(`command -v ${q(withArg[1])} >/dev/null && setsid -f ${q(withArg[1])} ${q(arg)} >/dev/null 2>&1 && echo started || echo "app ${withArg[1].replace(/"/g, "")} not found"`, "~", 20);
        return { text: r.output.trim(), summary: `Opened ${withArg[1]} ${arg}` };
      }
      const isLink = /^[a-z]+:\/\//i.test(t) || /^www\./i.test(t);
      const isPath = t.startsWith("/") || t.startsWith("~") || t.startsWith(".");
      const cmd = isLink || isPath
        ? `setsid -f xdg-open ${q(isLink && t.startsWith("www.") ? "https://" + t : t)} >/dev/null 2>&1`
        : `(setsid -f gtk-launch ${q(t)} >/dev/null 2>&1 || setsid -f gtk-launch ${q("org.kde." + t)} >/dev/null 2>&1 || (command -v ${q(t)} >/dev/null && setsid -f ${q(t)} >/dev/null 2>&1) || (flatpak list --app --columns=application | grep -i ${q(t)} | head -1 | xargs -r -I{} setsid -f flatpak run {} >/dev/null 2>&1)) && echo started || echo "could not find an app called ${t.replace(/"/g, "")}"`;
      const r = await sh(cmd, "~", 20);
      return { text: r.output.trim() || "opened", summary: `Opened ${t}` };
    }
    case "pc_media": {
      const a = s("action");
      const v = n("value");
      if (!(await permit("media", de() ? "Medien/Lautstärke" : "Media/volume", `${a}${v !== undefined ? " " + v : ""}`, signal))) return deny(a);
      const keys: Record<string, string> = { play_pause: "playpause", next: "next", previous: "previous" };
      if (keys[a]) {
        await invoke("pc_input", { a: { action: "key", keys: keys[a] } });
        return { text: `${a} sent`, summary: `Media: ${a}` };
      }
      const cmds: Record<string, string> = {
        stop: "dbus-send --session --type=method_call --dest=$(busctl --user list | awk '/org.mpris.MediaPlayer2/{print $1; exit}') /org/mpris/MediaPlayer2 org.mpris.MediaPlayer2.Player.Stop",
        volume_up: "wpctl set-volume -l 1.0 @DEFAULT_AUDIO_SINK@ 5%+",
        volume_down: "wpctl set-volume @DEFAULT_AUDIO_SINK@ 5%-",
        mute: "wpctl set-mute @DEFAULT_AUDIO_SINK@ toggle",
        set_volume: `wpctl set-volume -l 1.0 @DEFAULT_AUDIO_SINK@ ${Math.max(0, Math.min(100, v ?? 50))}%`,
      };
      const r = await sh(`${cmds[a] ?? "false"}; wpctl get-volume @DEFAULT_AUDIO_SINK@`, "~", 15);
      return { text: r.output.trim() || "done", summary: `Media: ${a}` };
    }
    case "pc_notify": {
      if (!(await permit("media", de() ? "Benachrichtigung" : "Notification", s("title"), signal))) return deny(s("title"));
      await sh(`notify-send -a NiceAI ${q(s("title"))} ${q(s("body"))}`, "~", 10);
      return { text: "notification shown", summary: `Notified: ${s("title")}` };
    }
    case "pc_clipboard": {
      if (s("action") === "set") {
        if (!(await permit("change", de() ? "Zwischenablage setzen" : "Set clipboard", s("text").slice(0, 300), signal))) return deny("clipboard");
        await sh(`printf %s ${q(s("text"))} | wl-copy`, "~", 10);
        return { text: "clipboard set", summary: "Set clipboard" };
      }
      if (!(await permit("read", de() ? "Zwischenablage lesen" : "Read clipboard", "", signal))) return deny("clipboard");
      const r = await sh("wl-paste -n 2>/dev/null | head -c 20000", "~", 10);
      return { text: r.output || "(clipboard is empty)", summary: "Read clipboard" };
    }
    case "pc_screenshot": {
      if (!(await permit("look", de() ? "Bildschirmfoto machen" : "Take a screenshot", de() ? "Die KI sieht deinen ganzen Bildschirm." : "The AI will see your whole screen.", signal))) return deny("screenshot");
      if (!lastScreen) lastScreen = await invoke<{ w: number; h: number }>("pc_screen");
      const bytes = await invoke<ArrayBuffer>("pc_screenshot");
      const url = await imageToDataUrl(new Blob([bytes], { type: "image/png" }), 1280);
      const img = new Image();
      img.src = url;
      await img.decode();
      shotScale = lastScreen.w / img.width;
      return {
        text: `Screenshot (${img.width}×${img.height} px; give pc_mouse coordinates in these pixels):`,
        image: url,
        summary: `Screenshot ${img.width}×${img.height}`,
      };
    }
    case "pc_system_info": {
      if (!(await permit("read", de() ? "Systeminfos lesen" : "Read system info", "", signal))) return deny("system info");
      const r = await sh(
        `echo "OS: $(. /etc/os-release; echo $PRETTY_NAME), kernel $(uname -r), up $(uptime -p)"; echo "CPU: $(grep -m1 'model name' /proc/cpuinfo | cut -d: -f2) ($(nproc) threads), load $(cut -d' ' -f1-3 /proc/loadavg)"; free -h | sed -n 1,2p; nvidia-smi --query-gpu=name,memory.used,memory.total,temperature.gpu,utilization.gpu --format=csv,noheader 2>/dev/null | sed 's/^/GPU: /'; df -h -x tmpfs -x devtmpfs -x efivarfs 2>/dev/null | head -8; echo "Top processes:"; ps -eo pid,pcpu,pmem,comm --sort=-pcpu | head -8`,
        "~",
        20,
      );
      return { text: r.output, summary: "System info" };
    }
    case "pc_kde": {
      const a = s("action");
      const v = s("value");
      if (!(await permit("change", de() ? "KDE-Einstellung ändern" : "Change KDE setting", `${a}${v ? ": " + v : ""}`, signal))) return deny(a);
      const cmds: Record<string, string> = {
        dark_mode: "plasma-apply-colorscheme BreezeDark",
        light_mode: "plasma-apply-colorscheme BreezeLight",
        color_scheme: `plasma-apply-colorscheme ${q(v)} || plasma-apply-colorscheme --list-schemes`,
        wallpaper: `plasma-apply-wallpaperimage ${q(v.replace(/^~/, "$HOME"))}`,
        brightness: `qdbus6 org.kde.ScreenBrightness /org/kde/ScreenBrightness/display0 org.kde.ScreenBrightness.Display.SetBrightness $(( ${Math.max(0, Math.min(100, Number(v) || 50))} * $(qdbus6 org.kde.ScreenBrightness /org/kde/ScreenBrightness/display0 org.kde.ScreenBrightness.Display.MaxBrightness) / 100 )) 0 2>&1 || echo "brightness control not supported for this monitor"`,
        night_light_on: "kwriteconfig6 --file kwinrc --group NightColor --key Active true && qdbus6 org.kde.KWin /KWin reconfigure && echo 'night light on'",
        night_light_off: "kwriteconfig6 --file kwinrc --group NightColor --key Active false && qdbus6 org.kde.KWin /KWin reconfigure && echo 'night light off'",
        open_settings: `setsid -f systemsettings ${q(v || "")} >/dev/null 2>&1 && echo opened`,
      };
      const r = await sh(cmds[a] ?? "echo unknown action", "~", 30);
      return { text: r.output.trim() || "done", summary: `KDE: ${a}${v ? " " + v : ""}` };
    }
    case "pc_mouse": {
      const a = s("action");
      const x = n("x");
      const y = n("y");
      const real = x !== undefined && y !== undefined ? { x: Math.round(x * shotScale), y: Math.round(y * shotScale) } : {};
      if (!(await permit("control", de() ? "Maus benutzen" : "Use the mouse", `${a}${x !== undefined ? ` at ${x},${y}` : ""}`, signal))) return deny(a);
      const r = await invoke<string>("pc_input", { a: { action: a, ...real, amount: n("amount") } });
      return { text: r, summary: `Mouse: ${a}${x !== undefined ? ` ${x},${y}` : ""}` };
    }
    case "pc_keyboard": {
      const a = s("action");
      const what = a === "type" ? s("text") : s("keys");
      if (!(await permit("control", de() ? "Tastatur benutzen" : "Use the keyboard", `${a}: ${what.slice(0, 300)}`, signal))) return deny(a);
      const r = await invoke<string>("pc_input", { a: { action: a === "type" ? "type" : "key", keys: s("keys"), text: s("text"), terminal: !!args.terminal } });
      return { text: r, summary: a === "type" ? `Typed ${what.length} chars` : `Pressed ${what}` };
    }
    default:
      throw new Error(`unknown PC tool ${name}`);
  }
}

export const isPcTool = (name: string) => name.startsWith("pc_");
