// Headless browser actions for the coding agent (on top of the Rust `browser_cdp` DevTools bridge).
import { invoke } from "@tauri-apps/api/core";
import { imageToDataUrl } from "./files";

type Json = Record<string, unknown>;

const cdp = <T = Json>(method: string, params: Json = {}) => invoke<T>("browser_cdp", { method, params });
/** Console/network messages since the last call. The browser's own favicon request is noise, not a bug. */
export const browserLogs = async (clear = true) => (await invoke<string[]>("browser_logs", { clear })).filter((l) => !/\/favicon\.ico\b/.test(l));
export const browserClose = () => invoke<void>("browser_close");
export const browserStatus = () => invoke<{ running: boolean; binary: string | null }>("browser_status");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Evaluate JS in the page and return its value (JSON-able). Throws the page's error text on exceptions. */
export async function evalJs<T = unknown>(expression: string, timeoutMs = 15000): Promise<T> {
  const r = await cdp<{ result: { value?: unknown; description?: string; type: string }; exceptionDetails?: { exception?: { description?: string }; text?: string } }>(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true, userGesture: true, timeout: timeoutMs },
  );
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "script error");
  return (r.result.value ?? r.result.description) as T;
}

let size = { width: 1280, height: 800 };

export async function setViewport(width: number, height: number) {
  size = { width: Math.max(320, Math.min(3840, width)), height: Math.max(320, Math.min(2400, height)) };
  await cdp("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 1, mobile: size.width < 600 });
}

/** Wait for the page to finish loading, plus a short settle time for scripts/frameworks. */
async function waitLoaded(maxMs = 15000, settleMs = 700) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    try {
      if ((await evalJs<string>("document.readyState", 3000)) === "complete") break;
    } catch {
      /* navigating */
    }
    await sleep(150);
  }
  await sleep(settleMs);
}

export interface PageInfo {
  url: string;
  title: string;
  logs: string[];
}

export async function openPage(url: string, width?: number, height?: number): Promise<PageInfo> {
  if (width || height) await setViewport(width ?? size.width, height ?? size.height);
  await browserLogs(true).catch(() => []);
  const nav = await cdp<{ errorText?: string }>("Page.navigate", { url });
  if (nav.errorText) throw new Error(`Could not open ${url}: ${nav.errorText}. Is the server running?`);
  await waitLoaded();
  return pageInfo();
}

export async function pageInfo(): Promise<PageInfo> {
  const [u, title] = await evalJs<[string, string]>("[location.href, document.title]");
  return { url: u, title, logs: await browserLogs(true) };
}

/** Screenshot as a downscaled JPEG data URL (what the model sees). */
export async function screenshot(opts: { fullPage?: boolean; selector?: string } = {}): Promise<string> {
  const params: Json = { format: "jpeg", quality: 75 };
  if (opts.selector) {
    const rect = await evalJs<{ x: number; y: number; width: number; height: number } | null>(
      `(() => { const e = document.querySelector(${JSON.stringify(opts.selector)}); if (!e) return null; e.scrollIntoView({block:"center"}); const r = e.getBoundingClientRect(); return {x: r.x + scrollX, y: r.y + scrollY, width: Math.max(1, r.width), height: Math.max(1, r.height)}; })()`,
    );
    if (!rect) throw new Error(`No element matches ${opts.selector}`);
    params.clip = { ...rect, scale: 1 };
    params.captureBeyondViewport = true;
  } else if (opts.fullPage) {
    const m = await cdp<{ cssContentSize: { width: number; height: number } }>("Page.getLayoutMetrics");
    params.clip = { x: 0, y: 0, width: Math.min(m.cssContentSize.width, 3840), height: Math.min(m.cssContentSize.height, 6000), scale: 1 };
    params.captureBeyondViewport = true;
  }
  const r = await cdp<{ data: string }>("Page.captureScreenshot", params);
  const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
  return imageToDataUrl(new Blob([bytes], { type: "image/jpeg" }), opts.fullPage ? 1400 : 1024);
}

/** Visible text of the page or of one element (whitespace collapsed). */
export async function readText(selector?: string, max = 6000): Promise<string> {
  const t = await evalJs<string | null>(
    `(() => { const e = ${selector ? `document.querySelector(${JSON.stringify(selector)})` : "document.body"}; return e ? e.innerText : null; })()`,
  );
  if (t === null) throw new Error(`No element matches ${selector}`);
  const s = t.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  return s.length > max ? s.slice(0, max) + `\n…(${s.length - max} more characters)` : s || "(no visible text)";
}

/** Find an element by CSS selector or by its visible text; scroll it into view and return its center. */
async function locate(selector?: string, text?: string): Promise<{ x: number; y: number; desc: string }> {
  const js = `(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    let el = null;
    const sel = ${JSON.stringify(selector ?? "")}, txt = ${JSON.stringify((text ?? "").trim().toLowerCase())};
    if (sel) el = [...document.querySelectorAll(sel)].find(vis) || document.querySelector(sel);
    if (!el && txt) {
      const pool = [...document.querySelectorAll('a,button,input,select,textarea,label,summary,[role=button],[role=link],[role=tab],[role=menuitem],[onclick],[tabindex]')].filter(vis);
      const name = (e) => (e.innerText || e.value || e.getAttribute("aria-label") || e.getAttribute("title") || e.getAttribute("placeholder") || "").trim().toLowerCase();
      el = pool.find((e) => name(e) === txt) || pool.find((e) => name(e).includes(txt));
      if (!el) el = [...document.querySelectorAll("body *")].filter((e) => vis(e) && e.children.length === 0).find((e) => (e.innerText || "").trim().toLowerCase().includes(txt));
    }
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "center" });
    const r = el.getBoundingClientRect();
    const d = el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".") : "");
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, desc: d + ' "' + (el.innerText || el.value || "").trim().slice(0, 40) + '"' };
  })()`;
  const hit = await evalJs<{ x: number; y: number; desc: string } | null>(js);
  if (!hit) throw new Error(`Nothing to click found for ${selector ? `selector ${selector}` : `text "${text}"`}. Use browser_read or a screenshot to see what is on the page.`);
  return hit;
}

export async function click(selector?: string, text?: string): Promise<{ target: string; info: PageInfo }> {
  const { x, y, desc } = await locate(selector, text);
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  await sleep(250);
  await waitLoaded(8000, 400);
  return { target: desc, info: await pageInfo() };
}

export async function typeText(selector: string, text: string, submit = false, clear = true): Promise<{ target: string; info: PageInfo }> {
  const { desc } = await locate(selector);
  await evalJs(
    `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); if (${clear} && "value" in e) { e.value = ""; e.dispatchEvent(new Event("input", {bubbles:true})); } })()`,
  );
  await cdp("Input.insertText", { text });
  if (submit) {
    const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...key, text: "\r" });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  }
  await sleep(250);
  await waitLoaded(8000, 400);
  return { target: desc, info: await pageInfo() };
}

/** localhost / loopback / file: pages count as "local" (no approval needed). */
export function isLocalUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === "file:" || u.protocol === "data:" || u.protocol === "about:") return true;
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    return ["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "::1"].includes(u.hostname) || u.hostname.endsWith(".localhost");
  } catch {
    return false;
  }
}
