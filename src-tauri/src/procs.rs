//! Long-running background processes for the coding agent (dev servers, watchers).
//! Each runs in its own process group so stopping it also stops its children (npm → node → vite).

use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;

/// Keep at most this much output per process (older output is dropped).
const KEEP: usize = 512 * 1024;

struct Out {
    data: Vec<u8>,
    /// bytes dropped from the front so far (so readers can ask "everything since offset N")
    dropped: u64,
}

pub struct Proc {
    child: Child,
    out: Arc<Mutex<Out>>,
    command: String,
    cwd: String,
    started: Instant,
}

#[derive(Default, Clone)]
pub struct Procs(pub Arc<Mutex<HashMap<String, Proc>>>);

#[derive(Serialize)]
pub struct ProcInfo {
    name: String,
    command: String,
    cwd: String,
    pid: u32,
    running: bool,
    exit_code: Option<i32>,
    secs: u64,
}

#[derive(Serialize)]
pub struct ProcOutput {
    text: String,
    /// pass this as `since` next time to get only new output
    next: u64,
    running: bool,
    exit_code: Option<i32>,
}

fn status(p: &mut Proc) -> (bool, Option<i32>) {
    match p.child.try_wait() {
        Ok(Some(s)) => (false, s.code()),
        Ok(None) => (true, None),
        Err(_) => (false, None),
    }
}

fn kill_group(p: &mut Proc) {
    let pid = p.child.id() as i32;
    unsafe {
        libc::kill(-pid, libc::SIGTERM);
    }
    let t = Instant::now();
    while t.elapsed() < Duration::from_millis(1500) {
        if let Ok(Some(_)) = p.child.try_wait() {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
    let _ = p.child.kill();
    let _ = p.child.wait();
}

/// Start `command` (bash) in `cwd` in the background. A process with the same name is stopped first.
#[tauri::command]
pub fn proc_start(procs: State<Procs>, name: String, cwd: String, command: String) -> Result<ProcInfo, String> {
    if let Some(mut old) = procs.0.lock().unwrap().remove(&name) {
        kill_group(&mut old);
    }
    let dir = crate::models::expand(&cwd);
    let mut cmd = Command::new("bash");
    cmd.args(["-lc", &command])
        .current_dir(&dir)
        .env("TERM", "dumb")
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        // dev servers must not pop up the user's browser
        .env("BROWSER", "none")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    unsafe {
        use std::os::unix::process::CommandExt;
        cmd.pre_exec(|| {
            libc::setpgid(0, 0);
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(|e| format!("could not start: {e}"))?;
    let out = Arc::new(Mutex::new(Out { data: Vec::new(), dropped: 0 }));
    let streams: Vec<Box<dyn Read + Send>> = vec![
        Box::new(child.stdout.take().unwrap()),
        Box::new(child.stderr.take().unwrap()),
    ];
    for mut s in streams {
        let o = out.clone();
        std::thread::spawn(move || {
            let mut chunk = [0u8; 8192];
            while let Ok(n) = s.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                let mut g = o.lock().unwrap();
                g.data.extend_from_slice(&chunk[..n]);
                if g.data.len() > KEEP * 2 {
                    let cut = g.data.len() - KEEP;
                    g.data.drain(..cut);
                    g.dropped += cut as u64;
                }
            }
        });
    }
    let info = ProcInfo { name: name.clone(), command: command.clone(), cwd: cwd.clone(), pid: child.id(), running: true, exit_code: None, secs: 0 };
    procs.0.lock().unwrap().insert(name, Proc { child, out, command, cwd, started: Instant::now() });
    Ok(info)
}

/// Output of a background process. `since` = the `next` value from the previous call (0 = from the start).
#[tauri::command]
pub fn proc_output(procs: State<Procs>, name: String, since: Option<u64>) -> Result<ProcOutput, String> {
    let mut map = procs.0.lock().unwrap();
    let p = map.get_mut(&name).ok_or_else(|| format!("no background process named '{name}'"))?;
    let (running, exit_code) = status(p);
    let g = p.out.lock().unwrap();
    let end = g.dropped + g.data.len() as u64;
    let from = since.unwrap_or(0).max(g.dropped).min(end);
    let text = String::from_utf8_lossy(&g.data[(from - g.dropped) as usize..]).into_owned();
    Ok(ProcOutput { text, next: end, running, exit_code })
}

#[tauri::command]
pub fn proc_stop(procs: State<Procs>, name: String) -> Result<bool, String> {
    let p = procs.0.lock().unwrap().remove(&name);
    match p {
        Some(mut p) => {
            kill_group(&mut p);
            Ok(true)
        }
        None => Ok(false),
    }
}

#[tauri::command]
pub fn proc_list(procs: State<Procs>) -> Vec<ProcInfo> {
    let mut map = procs.0.lock().unwrap();
    let mut v: Vec<ProcInfo> = map
        .iter_mut()
        .map(|(name, p)| {
            let (running, exit_code) = status(p);
            ProcInfo {
                name: name.clone(),
                command: p.command.clone(),
                cwd: p.cwd.clone(),
                pid: p.child.id(),
                running,
                exit_code,
                secs: p.started.elapsed().as_secs(),
            }
        })
        .collect();
    v.sort_by(|a, b| a.name.cmp(&b.name));
    v
}

pub fn stop_all(procs: &Procs) {
    let all: Vec<Proc> = procs.0.lock().unwrap().drain().map(|(_, p)| p).collect();
    for mut p in all {
        kill_group(&mut p);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runs_in_background_reads_output_and_stops_children() {
        let procs = Procs::default();
        let dir = std::env::temp_dir().to_string_lossy().into_owned();
        // a "server" that prints a URL, keeps running, and has a child process
        let cmd = "echo 'Local: http://localhost:5173/'; sleep 300 & echo child $!; wait";
        // use the same code path as the Tauri command
        {
            let p = &procs;
            let state: &Procs = p;
            let name = "dev".to_string();
            let mut c = Command::new("bash");
            c.args(["-lc", cmd]).current_dir(&dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
            unsafe {
                use std::os::unix::process::CommandExt;
                c.pre_exec(|| {
                    libc::setpgid(0, 0);
                    Ok(())
                });
            }
            let mut child = c.spawn().unwrap();
            let out = Arc::new(Mutex::new(Out { data: Vec::new(), dropped: 0 }));
            let mut so = child.stdout.take().unwrap();
            let o = out.clone();
            std::thread::spawn(move || {
                let mut b = [0u8; 1024];
                while let Ok(n) = so.read(&mut b) {
                    if n == 0 {
                        break;
                    }
                    o.lock().unwrap().data.extend_from_slice(&b[..n]);
                }
            });
            state.0.lock().unwrap().insert(name, Proc { child, out, command: cmd.into(), cwd: dir.clone(), started: Instant::now() });
        }
        std::thread::sleep(Duration::from_millis(600));
        let (text, child_pid) = {
            let mut m = procs.0.lock().unwrap();
            let p = m.get_mut("dev").unwrap();
            assert!(matches!(p.child.try_wait(), Ok(None)), "should still run");
            let t = String::from_utf8_lossy(&p.out.lock().unwrap().data).into_owned();
            let pid: i32 = t.lines().find(|l| l.starts_with("child ")).unwrap()[6..].trim().parse().unwrap();
            (t, pid)
        };
        assert!(text.contains("http://localhost:5173/"));
        assert_eq!(unsafe { libc::kill(child_pid, 0) }, 0, "child alive before stop");
        stop_all(&procs);
        std::thread::sleep(Duration::from_millis(200));
        assert_ne!(unsafe { libc::kill(child_pid, 0) }, 0, "child must be gone after stop");
        println!("OK: url seen, child {child_pid} stopped with the group");
    }
}
