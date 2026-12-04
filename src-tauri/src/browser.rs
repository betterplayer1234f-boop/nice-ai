//! Headless Chromium for the coding agent: it opens pages, takes screenshots and reads console errors.
//! Talks the Chrome DevTools Protocol over a private pipe (--remote-debugging-pipe): no network port,
//! a fresh throwaway profile every launch. The higher-level actions (open, click, type …) live in
//! src/lib/browser.ts on top of `browser_cdp`.

use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Write};
use std::os::fd::FromRawFd;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::State;
use tokio::sync::oneshot;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Value>>>>;

pub struct Browser {
    child: Child,
    writer: Arc<Mutex<File>>,
    pending: Pending,
    next: Arc<AtomicU64>,
    session: String,
    logs: Arc<Mutex<Vec<String>>>,
    profile: PathBuf,
    binary: String,
}

#[derive(Default, Clone)]
pub struct Browsers(pub Arc<Mutex<Option<Browser>>>);

#[derive(Serialize)]
pub struct BrowserStatus {
    running: bool,
    binary: Option<String>,
}

const CANDIDATES: &[&str] = &[
    "chromium",
    "chromium-browser",
    "google-chrome-stable",
    "google-chrome",
    "brave-browser",
    "brave",
    "microsoft-edge-stable",
    "vivaldi-stable",
];

/// The Chromium-family browser to use (NICEAI_BROWSER overrides).
pub fn find_binary() -> Option<String> {
    if let Ok(b) = std::env::var("NICEAI_BROWSER") {
        if !b.is_empty() {
            return Some(b);
        }
    }
    let path = std::env::var("PATH").unwrap_or_default();
    for c in CANDIDATES {
        for d in path.split(':') {
            let p = PathBuf::from(d).join(c);
            if p.is_file() {
                return Some(p.to_string_lossy().into_owned());
            }
        }
    }
    None
}

fn pipe() -> Result<(i32, i32), String> {
    let mut fds = [0i32; 2];
    if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err("pipe() failed".into());
    }
    Ok((fds[0], fds[1]))
}

/// One readable line for the agent from a DevTools event (None = not interesting).
fn log_line(method: &str, p: &Value) -> Option<String> {
    let s = |v: &Value| v.as_str().unwrap_or("").to_string();
    match method {
        "Runtime.consoleAPICalled" => {
            let kind = s(&p["type"]);
            let args: Vec<String> = p["args"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|x| {
                            if let Some(v) = x.get("value") {
                                if let Some(t) = v.as_str() {
                                    t.to_string()
                                } else {
                                    v.to_string()
                                }
                            } else {
                                s(&x["description"])
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            let text: String = args.join(" ").chars().take(600).collect();
            Some(format!("[console.{kind}] {text}"))
        }
        "Runtime.exceptionThrown" => {
            let d = &p["exceptionDetails"];
            let msg = d["exception"]["description"].as_str().map(|x| x.to_string()).unwrap_or_else(|| s(&d["text"]));
            let at = format!("{}:{}", s(&d["url"]), d["lineNumber"].as_i64().map(|n| n + 1).unwrap_or(0));
            Some(format!("[uncaught error] {} (at {at})", msg.chars().take(800).collect::<String>()))
        }
        "Log.entryAdded" => {
            let e = &p["entry"];
            let level = s(&e["level"]);
            if level == "verbose" || level == "info" {
                return None;
            }
            Some(format!("[{level}] {} {}", s(&e["text"]).chars().take(400).collect::<String>(), s(&e["url"])))
        }
        "Network.loadingFailed" => {
            if p["canceled"].as_bool() == Some(true) {
                return None;
            }
            Some(format!("[request failed] {} ({})", s(&p["errorText"]), s(&p["requestId"])))
        }
        "Network.responseReceived" => {
            let r = &p["response"];
            let status = r["status"].as_i64().unwrap_or(0);
            if status >= 400 {
                Some(format!("[http {status}] {} ({})", s(&r["url"]), s(&p["type"])))
            } else if s(&p["type"]) == "Document" {
                Some(format!("[page {status}] {}", s(&r["url"])))
            } else {
                None
            }
        }
        "Network.requestWillBeSent" => None,
        _ => None,
    }
}

fn launch() -> Result<Browser, String> {
    let binary = find_binary().ok_or_else(|| {
        "No Chromium-based browser found. Install one (e.g. `sudo apt install chromium` or `sudo pacman -S chromium`) or set NICEAI_BROWSER.".to_string()
    })?;
    let profile = crate::engine::data_dir().join("tmp").join(format!("browser-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&profile);
    std::fs::create_dir_all(&profile).map_err(|e| e.to_string())?;

    // parent → child (child reads fd 3), child → parent (child writes fd 4)
    let (to_child_r, to_child_w) = pipe()?;
    let (from_child_r, from_child_w) = pipe()?;

    let mut cmd = Command::new(&binary);
    cmd.args([
        "--headless=new",
        "--remote-debugging-pipe",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-extensions",
        "--disable-component-update",
        "--metrics-recording-only",
        "--mute-audio",
        "--hide-scrollbars",
        "--window-size=1280,800",
    ])
    .arg(format!("--user-data-dir={}", profile.display()))
    .arg("about:blank")
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());
    unsafe {
        use std::os::unix::process::CommandExt;
        cmd.pre_exec(move || {
            libc::setpgid(0, 0);
            // move both ends above fd 9 first so dup2 onto 3/4 can never clobber one of them
            let r = libc::fcntl(to_child_r, libc::F_DUPFD_CLOEXEC, 10);
            let w = libc::fcntl(from_child_w, libc::F_DUPFD_CLOEXEC, 10);
            if r < 0 || w < 0 || libc::dup2(r, 3) < 0 || libc::dup2(w, 4) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = cmd.spawn().map_err(|e| format!("could not start {binary}: {e}"));
    unsafe {
        libc::close(to_child_r);
        libc::close(from_child_w);
    }
    let child = match child {
        Ok(c) => c,
        Err(e) => {
            unsafe {
                libc::close(to_child_w);
                libc::close(from_child_r);
            }
            return Err(e);
        }
    };
    let writer = Arc::new(Mutex::new(unsafe { File::from_raw_fd(to_child_w) }));
    let mut reader = unsafe { File::from_raw_fd(from_child_r) };
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let logs = Arc::new(Mutex::new(Vec::<String>::new()));

    {
        let pending = pending.clone();
        let logs = logs.clone();
        std::thread::spawn(move || {
            let mut buf: Vec<u8> = Vec::new();
            let mut chunk = vec![0u8; 1 << 16];
            loop {
                let n = match reader.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                buf.extend_from_slice(&chunk[..n]);
                while let Some(pos) = buf.iter().position(|&b| b == 0) {
                    let msg: Vec<u8> = buf.drain(..=pos).collect();
                    let Ok(v) = serde_json::from_slice::<Value>(&msg[..msg.len() - 1]) else { continue };
                    if let Some(id) = v.get("id").and_then(|x| x.as_u64()) {
                        if let Some(tx) = pending.lock().unwrap().remove(&id) {
                            let _ = tx.send(v);
                        }
                    } else if let Some(m) = v.get("method").and_then(|x| x.as_str()) {
                        if let Some(line) = log_line(m, &v["params"]) {
                            let mut g = logs.lock().unwrap();
                            g.push(line);
                            if g.len() > 400 {
                                g.drain(..100);
                            }
                        }
                    }
                }
            }
            // browser gone: fail everything still waiting
            pending.lock().unwrap().clear();
        });
    }

    Ok(Browser { child, writer, pending, next: Arc::new(AtomicU64::new(1)), session: String::new(), logs, profile, binary })
}

async fn send(writer: &Arc<Mutex<File>>, pending: &Pending, next: &AtomicU64, session: Option<&str>, method: &str, params: Value) -> Result<Value, String> {
    let id = next.fetch_add(1, Ordering::SeqCst);
    let mut msg = json!({ "id": id, "method": method, "params": params });
    if let Some(s) = session {
        msg["sessionId"] = json!(s);
    }
    let (tx, rx) = oneshot::channel();
    pending.lock().unwrap().insert(id, tx);
    {
        let mut w = writer.lock().unwrap();
        let mut bytes = serde_json::to_vec(&msg).map_err(|e| e.to_string())?;
        bytes.push(0);
        if let Err(e) = w.write_all(&bytes) {
            pending.lock().unwrap().remove(&id);
            return Err(format!("browser is not responding ({e})"));
        }
    }
    let resp = match tokio::time::timeout(Duration::from_secs(45), rx).await {
        Ok(Ok(v)) => v,
        Ok(Err(_)) => return Err("the browser closed".into()),
        Err(_) => {
            pending.lock().unwrap().remove(&id);
            return Err(format!("{method} timed out"));
        }
    };
    if let Some(err) = resp.get("error") {
        return Err(format!("{method}: {}", err["message"].as_str().unwrap_or("error")));
    }
    Ok(resp.get("result").cloned().unwrap_or(Value::Null))
}

/// Start the browser if needed and attach to one page. Returns the handles needed to talk to it.
async fn ensure(state: &Browsers) -> Result<(Arc<Mutex<File>>, Pending, Arc<AtomicU64>, String), String> {
    {
        let mut g = state.0.lock().unwrap();
        let stale = match g.as_mut() {
            Some(b) => {
                if matches!(b.child.try_wait(), Ok(None)) && !b.session.is_empty() {
                    return Ok((b.writer.clone(), b.pending.clone(), b.next.clone(), b.session.clone()));
                }
                true
            }
            None => false,
        };
        if stale {
            // crashed or half-started: clean up and start over
            if let Some(mut old) = g.take() {
                shutdown(&mut old);
            }
        }
    }
    let b = tauri::async_runtime::spawn_blocking(launch).await.map_err(|e| e.to_string())??;
    let (w, p, n) = (b.writer.clone(), b.pending.clone(), b.next.clone());
    *state.0.lock().unwrap() = Some(b);
    let setup = async {
        let t = send(&w, &p, &n, None, "Target.createTarget", json!({ "url": "about:blank" })).await?;
        let target = t["targetId"].as_str().unwrap_or("").to_string();
        let a = send(&w, &p, &n, None, "Target.attachToTarget", json!({ "targetId": target, "flatten": true })).await?;
        let session = a["sessionId"].as_str().unwrap_or("").to_string();
        for m in ["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"] {
            send(&w, &p, &n, Some(&session), m, json!({})).await?;
        }
        send(&w, &p, &n, Some(&session), "Emulation.setDeviceMetricsOverride", json!({ "width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": false })).await?;
        Ok::<String, String>(session)
    };
    match setup.await {
        Ok(session) => {
            if let Some(b) = state.0.lock().unwrap().as_mut() {
                b.session = session.clone();
            }
            Ok((w, p, n, session))
        }
        Err(e) => {
            if let Some(mut b) = state.0.lock().unwrap().take() {
                shutdown(&mut b);
            }
            Err(format!("browser start failed: {e}"))
        }
    }
}

/// Send one DevTools command to the agent's page (starts the browser on first use).
#[tauri::command]
pub async fn browser_cdp(state: State<'_, Browsers>, method: String, params: Option<Value>) -> Result<Value, String> {
    let (w, p, n, session) = ensure(&state).await?;
    send(&w, &p, &n, Some(&session), &method, params.unwrap_or(json!({}))).await
}

/// Console messages, errors and failed requests collected since the last call (clear=true empties the list).
#[tauri::command]
pub fn browser_logs(state: State<Browsers>, clear: Option<bool>) -> Vec<String> {
    let g = state.0.lock().unwrap();
    let Some(b) = g.as_ref() else { return vec![] };
    let mut l = b.logs.lock().unwrap();
    if clear.unwrap_or(true) {
        std::mem::take(&mut *l)
    } else {
        l.clone()
    }
}

#[tauri::command]
pub fn browser_status(state: State<Browsers>) -> BrowserStatus {
    let mut g = state.0.lock().unwrap();
    if let Some(b) = g.as_mut() {
        if matches!(b.child.try_wait(), Ok(None)) {
            return BrowserStatus { running: true, binary: Some(b.binary.clone()) };
        }
    }
    BrowserStatus { running: false, binary: find_binary() }
}

fn shutdown(b: &mut Browser) {
    let pid = b.child.id() as i32;
    unsafe {
        libc::kill(-pid, libc::SIGTERM);
    }
    for _ in 0..30 {
        if let Ok(Some(_)) = b.child.try_wait() {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
    let _ = b.child.wait();
    let _ = std::fs::remove_dir_all(&b.profile);
}

#[tauri::command]
pub fn browser_close(state: State<Browsers>) {
    if let Some(mut b) = state.0.lock().unwrap().take() {
        shutdown(&mut b);
    }
}

pub fn stop_all(state: &Browsers) {
    if let Some(mut b) = state.0.lock().unwrap().take() {
        shutdown(&mut b);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_page_reads_errors_and_screenshots() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let st = Browsers::default();
            let (w, p, n, s) = ensure(&st).await.expect("launch");
            let html = "data:text/html,<h1 id=t>Hello NiceAI</h1><script>console.error('boom from page');undefinedFn()</script>";
            send(&w, &p, &n, Some(&s), "Page.navigate", json!({ "url": html })).await.unwrap();
            tokio::time::sleep(Duration::from_millis(800)).await;
            let r = send(&w, &p, &n, Some(&s), "Runtime.evaluate", json!({ "expression": "document.querySelector('#t').innerText", "returnByValue": true })).await.unwrap();
            assert_eq!(r["result"]["value"], "Hello NiceAI");
            let shot = send(&w, &p, &n, Some(&s), "Page.captureScreenshot", json!({ "format": "png" })).await.unwrap();
            assert!(shot["data"].as_str().unwrap().len() > 1000);
            let logs = st.0.lock().unwrap().as_ref().unwrap().logs.lock().unwrap().clone();
            println!("LOGS: {logs:#?}");
            assert!(logs.iter().any(|l| l.contains("boom from page")));
            assert!(logs.iter().any(|l| l.contains("undefinedFn")));
            stop_all(&st);
        });
    }
}
