//! Backend for the Code tab: project files, search, running commands, git, and terminals (PTY).

use portable_pty::{native_pty_system, Child as PtyChild, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};

const IGNORED: &[&str] = &[
    ".git", "node_modules", "target", "dist", "build", ".next", ".nuxt", "__pycache__", ".venv", "venv", ".idea", ".vscode",
    ".cache", ".gradle", "out", ".svelte-kit", ".turbo", "coverage", ".mypy_cache", ".pytest_cache", "Library", "Intermediate",
    "Binaries", "DerivedDataCache", "Saved",
];

fn inside(root: &Path, p: &Path) -> Result<PathBuf, String> {
    // Resolve a path that must stay inside the project root.
    let joined = if p.is_absolute() { p.to_path_buf() } else { root.join(p) };
    let mut clean = PathBuf::new();
    for c in joined.components() {
        match c {
            std::path::Component::ParentDir => {
                clean.pop();
            }
            std::path::Component::CurDir => {}
            other => clean.push(other.as_os_str()),
        }
    }
    let root_c = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let check = clean.canonicalize().unwrap_or_else(|_| clean.clone());
    if !check.starts_with(&root_c) && !clean.starts_with(root) {
        return Err(format!("path is outside the project: {}", p.display()));
    }
    Ok(clean)
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    dir: bool,
    size: u64,
}

#[tauri::command]
pub fn fs_list(path: String) -> Result<Vec<Entry>, String> {
    let rd = std::fs::read_dir(crate::models::expand(&path)).map_err(|e| e.to_string())?;
    let mut out: Vec<Entry> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let md = e.metadata().ok()?;
            Some(Entry { path: e.path().to_string_lossy().into(), dir: md.is_dir(), size: md.len(), name })
        })
        .collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

/// Compact project tree for the AI (paths relative to root).
#[tauri::command]
pub async fn project_tree(root: String, max: Option<usize>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(crate::models::expand(&root));
        let max = max.unwrap_or(400);
        let mut out = vec![];
        let mut stack = vec![root.clone()];
        while let Some(d) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&d) else { continue };
            let mut items: Vec<_> = rd.flatten().collect();
            items.sort_by_key(|e| e.file_name());
            for e in items.into_iter().rev() {
                let name = e.file_name().to_string_lossy().to_string();
                let p = e.path();
                if p.is_dir() {
                    if IGNORED.contains(&name.as_str()) || name.starts_with('.') {
                        continue;
                    }
                    stack.push(p.clone());
                    if let Ok(rel) = p.strip_prefix(&root) {
                        out.push(format!("{}/", rel.display()));
                    }
                } else if let Ok(rel) = p.strip_prefix(&root) {
                    out.push(rel.display().to_string());
                }
                if out.len() >= max {
                    out.push("… (more files not shown)".into());
                    return Ok(out);
                }
            }
        }
        out.sort();
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn fs_read(root: String, path: String, max_bytes: Option<usize>) -> Result<String, String> {
    let root = PathBuf::from(crate::models::expand(&root));
    let p = inside(&root, Path::new(&path))?;
    let data = std::fs::read(&p).map_err(|e| format!("{}: {e}", p.display()))?;
    let max = max_bytes.unwrap_or(2_000_000);
    if data.len() > max {
        return Err(format!("file too large ({} bytes)", data.len()));
    }
    if data.iter().take(8000).any(|&b| b == 0) {
        return Err("binary file".into());
    }
    Ok(String::from_utf8_lossy(&data).into_owned())
}

/// Raw bytes of a project file (images for the agent), max 25 MB.
#[tauri::command]
pub fn fs_read_bytes(root: String, path: String) -> Result<tauri::ipc::Response, String> {
    let root = PathBuf::from(crate::models::expand(&root));
    let p = inside(&root, Path::new(&path))?;
    let md = std::fs::metadata(&p).map_err(|e| format!("{}: {e}", p.display()))?;
    if md.len() > 25_000_000 {
        return Err(format!("file too large ({} bytes)", md.len()));
    }
    std::fs::read(&p).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_write(root: String, path: String, contents: String) -> Result<(), String> {
    let root = PathBuf::from(crate::models::expand(&root));
    let p = inside(&root, Path::new(&path))?;
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&p, contents).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn fs_exists(root: String, path: String) -> bool {
    let root = PathBuf::from(crate::models::expand(&root));
    inside(&root, Path::new(&path)).map(|p| p.exists()).unwrap_or(false)
}

#[derive(Serialize)]
pub struct Hit {
    path: String,
    line: usize,
    text: String,
}

/// Search file contents (ripgrep if installed, else a simple walk).
#[tauri::command]
pub async fn fs_search(root: String, query: String, max: Option<usize>) -> Result<Vec<Hit>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = PathBuf::from(crate::models::expand(&root));
        let max = max.unwrap_or(80);
        let mut out = vec![];
        if let Ok(o) = Command::new("rg").args(["-n", "--no-heading", "-S", "-m", "5", "--max-columns", "240", "--", &query]).current_dir(&root).output() {
            for line in String::from_utf8_lossy(&o.stdout).lines() {
                let mut parts = line.splitn(3, ':');
                if let (Some(p), Some(l), Some(t)) = (parts.next(), parts.next(), parts.next()) {
                    out.push(Hit { path: p.into(), line: l.parse().unwrap_or(0), text: t.trim().chars().take(240).collect() });
                }
                if out.len() >= max {
                    break;
                }
            }
            return Ok(out);
        }
        let q = query.to_lowercase();
        let mut stack = vec![root.clone()];
        while let Some(d) = stack.pop() {
            let Ok(rd) = std::fs::read_dir(&d) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                let name = e.file_name().to_string_lossy().to_string();
                if p.is_dir() {
                    if !IGNORED.contains(&name.as_str()) && !name.starts_with('.') {
                        stack.push(p);
                    }
                    continue;
                }
                if e.metadata().map(|m| m.len() > 1_000_000).unwrap_or(true) {
                    continue;
                }
                let Ok(txt) = std::fs::read_to_string(&p) else { continue };
                for (i, l) in txt.lines().enumerate() {
                    if l.to_lowercase().contains(&q) {
                        let rel = p.strip_prefix(&root).unwrap_or(&p).display().to_string();
                        out.push(Hit { path: rel, line: i + 1, text: l.trim().chars().take(240).collect() });
                        if out.len() >= max {
                            return Ok(out);
                        }
                    }
                }
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct RunResult {
    code: Option<i32>,
    output: String,
    timed_out: bool,
    ms: u64,
}

fn collect(mut cmd: Command, timeout: Duration) -> Result<RunResult, String> {
    let start = Instant::now();
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let buf = Arc::new(Mutex::new(Vec::<u8>::new()));
    let mut handles = vec![];
    for s in [child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>)]
        .into_iter()
        .flatten()
    {
        let b = buf.clone();
        handles.push(std::thread::spawn(move || {
            let mut s = s;
            let mut chunk = [0u8; 8192];
            while let Ok(n) = s.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                let mut g = b.lock().unwrap();
                if g.len() < 4_000_000 {
                    g.extend_from_slice(&chunk[..n]);
                }
            }
        }));
    }
    let mut timed_out = false;
    let code = loop {
        if let Ok(Some(st)) = child.try_wait() {
            break st.code();
        }
        if start.elapsed() > timeout {
            timed_out = true;
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(40));
    };
    for h in handles {
        let _ = h.join();
    }
    let output = String::from_utf8_lossy(&buf.lock().unwrap()).into_owned();
    Ok(RunResult { code, output, timed_out, ms: start.elapsed().as_millis() as u64 })
}

/// Run a shell command in the project folder (used by the agent after the user approves it).
#[tauri::command]
pub async fn run_shell(cwd: String, command: String, timeout_secs: Option<u64>) -> Result<RunResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("bash");
        cmd.args(["-lc", &command]).current_dir(crate::models::expand(&cwd)).env("TERM", "dumb").env("CI", "1");
        unsafe {
            use std::os::unix::process::CommandExt;
            cmd.pre_exec(|| {
                libc::setpgid(0, 0);
                Ok(())
            });
        }
        collect(cmd, Duration::from_secs(timeout_secs.unwrap_or(180)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Run a program with an argument list (no shell quoting issues), e.g. git.
#[tauri::command]
pub async fn run_program(cwd: String, program: String, args: Vec<String>, timeout_secs: Option<u64>) -> Result<RunResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(&program);
        cmd.args(&args).current_dir(crate::models::expand(&cwd)).env("GIT_TERMINAL_PROMPT", "0").env("GIT_PAGER", "cat");
        collect(cmd, Duration::from_secs(timeout_secs.unwrap_or(60)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ---------------- Terminals ---------------- */

pub struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn PtyChild + Send + Sync>,
}

#[derive(Default, Clone)]
pub struct Terms(pub Arc<Mutex<HashMap<String, Term>>>);

#[derive(Clone, Serialize)]
struct TermData {
    id: String,
    data: String,
}

#[tauri::command]
pub fn term_open(app: AppHandle, terms: State<Terms>, id: String, cwd: String, cols: u16, rows: u16) -> Result<(), String> {
    if let Some(mut old) = terms.0.lock().unwrap().remove(&id) {
        let _ = old.child.kill();
    }
    let pty = native_pty_system();
    let pair = pty
        .openpty(PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into());
    let mut cmd = CommandBuilder::new(shell);
    cmd.cwd(crate::models::expand(&cwd));
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id2 = id.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 16384];
        let mut pending: Vec<u8> = vec![];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    pending.extend_from_slice(&buf[..n]);
                    // keep incomplete UTF-8 sequences for the next read
                    let valid = match std::str::from_utf8(&pending) {
                        Ok(_) => pending.len(),
                        Err(e) => e.valid_up_to(),
                    };
                    if valid > 0 {
                        let s = String::from_utf8_lossy(&pending[..valid]).into_owned();
                        pending.drain(..valid);
                        let _ = app.emit("term-data", TermData { id: id2.clone(), data: s });
                    }
                }
            }
        }
        let _ = app.emit("term-exit", TermData { id: id2, data: String::new() });
    });
    terms.0.lock().unwrap().insert(id, Term { master: pair.master, writer, child });
    Ok(())
}

#[tauri::command]
pub fn term_write(terms: State<Terms>, id: String, data: String) -> Result<(), String> {
    let mut g = terms.0.lock().unwrap();
    let t = g.get_mut(&id).ok_or("no terminal")?;
    t.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
    t.writer.flush().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_resize(terms: State<Terms>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let g = terms.0.lock().unwrap();
    let t = g.get(&id).ok_or("no terminal")?;
    t.master
        .resize(PtySize { rows: rows.max(2), cols: cols.max(10), pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn term_close(terms: State<Terms>, id: String) {
    if let Some(mut t) = terms.0.lock().unwrap().remove(&id) {
        let _ = t.child.kill();
    }
}

pub fn close_all(terms: &Terms) {
    for (_, mut t) in terms.0.lock().unwrap().drain() {
        let _ = t.child.kill();
    }
}

/* ---------------- KDE theme ---------------- */

#[derive(Serialize, Default)]
pub struct KdeTheme {
    found: bool,
    dark: bool,
    window_bg: String,
    window_alt: String,
    view_bg: String,
    view_alt: String,
    button_bg: String,
    header_bg: String,
    fg: String,
    fg_inactive: String,
    accent: String,
    selection: String,
    selection_fg: String,
    font: String,
    font_pt: f32,
    mono: String,
}

fn rgb(s: &str) -> Option<String> {
    let v: Vec<u8> = s.split(',').filter_map(|x| x.trim().parse().ok()).collect();
    (v.len() >= 3).then(|| format!("#{:02x}{:02x}{:02x}", v[0], v[1], v[2]))
}

#[tauri::command]
pub fn kde_theme() -> KdeTheme {
    let home = std::env::var("HOME").unwrap_or_default();
    let Ok(txt) = std::fs::read_to_string(format!("{home}/.config/kdeglobals")) else { return KdeTheme::default() };
    let mut sec = String::new();
    let mut map: HashMap<(String, String), String> = HashMap::new();
    for line in txt.lines() {
        let l = line.trim();
        if l.starts_with('[') {
            sec = l.to_string();
        } else if let Some((k, v)) = l.split_once('=') {
            map.entry((sec.clone(), k.trim().to_string())).or_insert_with(|| v.trim().to_string());
        }
    }
    let get = |s: &str, k: &str| map.get(&(s.to_string(), k.to_string())).cloned();
    let c = |s: &str, k: &str, d: &str| get(s, k).and_then(|v| rgb(&v)).unwrap_or_else(|| d.to_string());
    let window_bg = c("[Colors:Window]", "BackgroundNormal", "#202326");
    let lum = {
        let h = u32::from_str_radix(&window_bg[1..], 16).unwrap_or(0x202326);
        let (r, g, b) = ((h >> 16) & 255, (h >> 8) & 255, h & 255);
        (0.2126 * r as f32 + 0.7152 * g as f32 + 0.0722 * b as f32) / 255.0
    };
    let accent = get("[General]", "AccentColor")
        .and_then(|v| rgb(&v))
        .unwrap_or_else(|| c("[Colors:Selection]", "BackgroundNormal", "#3daee9"));
    let font_raw = get("[General]", "font").unwrap_or_else(|| "Noto Sans,10".into());
    let mut fp = font_raw.split(',');
    let font = fp.next().unwrap_or("Noto Sans").to_string();
    let font_pt = fp.next().and_then(|x| x.parse().ok()).unwrap_or(10.0);
    let mono = get("[General]", "fixed").and_then(|f| f.split(',').next().map(|s| s.to_string())).unwrap_or_else(|| "Noto Sans Mono".into());
    KdeTheme {
        found: true,
        dark: lum < 0.5,
        window_alt: c("[Colors:Window]", "BackgroundAlternate", "#292c30"),
        view_bg: c("[Colors:View]", "BackgroundNormal", "#141618"),
        view_alt: c("[Colors:View]", "BackgroundAlternate", "#1d1f22"),
        button_bg: c("[Colors:Button]", "BackgroundNormal", "#292c30"),
        header_bg: c("[Colors:Header]", "BackgroundNormal", "#292c30"),
        fg: c("[Colors:Window]", "ForegroundNormal", "#fcfcfc"),
        fg_inactive: c("[Colors:Window]", "ForegroundInactive", "#a1a9b1"),
        selection: c("[Colors:Selection]", "BackgroundNormal", "#3daee9"),
        selection_fg: c("[Colors:Selection]", "ForegroundNormal", "#ffffff"),
        window_bg,
        accent,
        font,
        font_pt,
        mono,
    }
}
