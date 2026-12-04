// like tools/uitest/shoot.mjs but: job = name|query|wait|js|postMs ; prints what the js returned
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
const [,, outDir, ...jobs] = process.argv;
mkdirSync(outDir, { recursive: true });
const W = Number(process.env.W || 1400), H = Number(process.env.H || 880);
const ch = spawn("chromium", ["--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", `--user-data-dir=${outDir}/../prof-${Date.now()}`, "--remote-debugging-port=9556", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 50; i++) { try { await (await fetch("http://127.0.0.1:9556/json/version")).json(); break; } catch { await sleep(200); } }
const page = (await (await fetch("http://127.0.0.1:9556/json/list")).json()).find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = new Map(); const logs = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); } else if (d.method === "Runtime.exceptionThrown") logs.push("EXC " + (d.params.exceptionDetails.exception?.description ?? "").slice(0, 600)); else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") logs.push("CONSOLE " + d.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 400)); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
await send("Runtime.enable"); await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
for (const job of jobs) {
  const [name, q, wait = "2500", js = "", post = "900"] = job.split("|");
  await send("Page.navigate", { url: "http://localhost:8977/?" + q }); await sleep(Number(wait));
  if (js) { const r = await send("Runtime.evaluate", { expression: js, awaitPromise: true, returnByValue: true }); if (r.result?.result?.value !== undefined) console.log(name, "→", JSON.stringify(r.result.result.value)); if (r.result?.exceptionDetails) console.log(name, "JS ERROR", r.result.exceptionDetails.exception?.description?.slice(0, 300)); await sleep(Number(post)); }
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${outDir}/${name}.png`, Buffer.from(r.result.data, "base64")); console.log("shot", name);
}
console.log([...new Set(logs)].slice(0, 12).join("\n") || "no errors"); ws.close(); ch.kill();
