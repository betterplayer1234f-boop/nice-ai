import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
const [,, outDir, ...jobs] = process.argv;
mkdirSync(outDir, { recursive: true });
const ch = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${outDir}/../prof-${Date.now()}`, "--remote-debugging-port=9555", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 50; i++) { try { await (await fetch("http://127.0.0.1:9555/json/version")).json(); break; } catch { await sleep(200); } }
const page = (await (await fetch("http://127.0.0.1:9555/json/list")).json()).find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const logs = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } else if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description ?? "").slice(0, 600)); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable"); await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 880, deviceScaleFactor: 1, mobile: false });
for (const job of jobs) {
  const [name, q, wait = "2500", js = ""] = job.split("|");
  await send("Page.navigate", { url: "http://localhost:8977/?" + q }); await sleep(Number(wait));
  if (js) { await send("Runtime.evaluate", { expression: js, awaitPromise: true }); await sleep(900); }
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${outDir}/${name}.png`, Buffer.from(r.result.data, "base64")); console.log("shot", name);
}
console.log([...new Set(logs)].slice(0, 10).join("\n")); ws.close(); ch.kill();
