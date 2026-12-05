//! Runs llama.cpp `llama-server` instances, one per role (chat, embed, asr, tts).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

pub struct Instance {
    child: Child,
    info: InstanceInfo,
}

#[derive(Clone, Serialize)]
pub struct InstanceInfo {
    pub role: String,
    pub port: u16,
    pub model: String,
    pub pid: u32,
    pub started: u64,
    pub host: String,
}

#[derive(Default, Clone)]
pub struct Engines(pub Arc<Mutex<HashMap<String, Instance>>>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartOpts {
    pub role: String,
    pub model: String,
    pub mmproj: Option<String>,
    /// separate MTP draft head file, used with spec "draft-mtp"
    pub mtp: Option<String>,
    pub port: u16,
    pub host: Option<String>,
    pub ctx: Option<u32>,
    pub gpu_layers: Option<String>,
    pub flash_attn: Option<String>,
    pub cache_k: Option<String>,
    pub cache_v: Option<String>,
    pub threads: Option<i32>,
    pub threads_batch: Option<i32>,
    pub cache_reuse: Option<u32>,
    pub parallel: Option<i32>,
    pub api_key: Option<String>,
    pub cpu_only: Option<bool>,
    /// Keep all attention/shared layers on GPU (-ngl 99 -cmoe) and cache hot MoE experts in VRAM
    pub cpu_moe: Option<bool>,
    pub moe_cache_mib: Option<u32>,
    /// Share of MoE cache misses computed directly on CPU (DDR4/DDR5) instead of stalling PCIe (0..1)
    pub moe_cache_cpu_share: Option<f32>,
    /// Keep vocabulary sampling on GPU (-bs) to avoid copying logits over PCIe every token
    pub backend_sampling: Option<bool>,
    /// Pin generation threads strictly to distinct physical cores with spin-polling, keeping batch threads unpinned
    pub pin_physical_cores: Option<bool>,
    pub embedding: Option<bool>,
    pub spec: Option<String>,
    pub cache_k_draft: Option<String>,
    pub cache_v_draft: Option<String>,
    pub draft_ubatch: Option<u32>,
    pub alias: Option<String>,
    pub fit_margin: Option<u32>,
    pub mlock: Option<bool>,
    pub mmproj_cpu: Option<bool>,
    pub reasoning_budget: Option<i32>,
    pub draft_max: Option<u32>,
    pub ubatch: Option<u32>,
    pub extra: Option<Vec<String>>,
}

#[derive(Clone, Serialize)]
struct LogEvent {
    role: String,
    line: String,
}

#[derive(Clone, Serialize)]
struct ExitEvent {
    role: String,
    code: Option<i32>,
}

pub fn data_dir() -> PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".into());
    let base = std::env::var("XDG_DATA_HOME").unwrap_or_else(|_| format!("{home}/.local/share"));
    PathBuf::from(base).join("niceai")
}

pub fn engine_dir() -> PathBuf {
    data_dir().join("engine/llama/current")
}

#[derive(Serialize)]
pub struct EngineInfo {
    dir: String,
    server: String,
    installed: bool,
    data_dir: String,
}

#[tauri::command]
pub fn engine_info() -> EngineInfo {
    let dir = engine_dir();
    let server = dir.join("llama-server");
    EngineInfo {
        dir: dir.to_string_lossy().into(),
        installed: server.exists(),
        server: server.to_string_lossy().into(),
        data_dir: data_dir().to_string_lossy().into(),
    }
}

fn kill_instance(inst: &mut Instance) {
    let pid = inst.child.id() as i32;
    unsafe {
        libc::kill(pid, libc::SIGTERM);
    }
    for _ in 0..30 {
        if let Ok(Some(_)) = inst.child.try_wait() {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let _ = inst.child.kill();
    let _ = inst.child.wait();
}

/// Reads Linux sysfs CPU topology to build a hex affinity mask with one logical CPU per distinct
/// physical core (e.g. `0x00ff` on an 8c/16t Intel CPU) plus a mask covering all online CPUs.
fn cpu_affinity_masks() -> Option<(String, String)> {
    let mut seen = std::collections::BTreeSet::new();
    let mut phys_cpus: Vec<u32> = Vec::new();
    let mut all_cpus: Vec<u32> = Vec::new();
    let rd = std::fs::read_dir("/sys/devices/system/cpu").ok()?;
    let mut ids: Vec<u32> = rd
        .flatten()
        .filter_map(|e| {
            let name = e.file_name();
            let s = name.to_string_lossy();
            s.strip_prefix("cpu")?.parse::<u32>().ok()
        })
        .collect();
    ids.sort_unstable();
    for cpu in ids {
        let online = std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{cpu}/online"))
            .map(|s| s.trim() == "1")
            .unwrap_or(true);
        if !online {
            continue;
        }
        all_cpus.push(cpu);
        let pkg = std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{cpu}/topology/physical_package_id"))
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(0);
        let core = std::fs::read_to_string(format!("/sys/devices/system/cpu/cpu{cpu}/topology/core_id"))
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok())
            .unwrap_or(cpu);
        if seen.insert((pkg, core)) {
            phys_cpus.push(cpu);
        }
    }
    if phys_cpus.is_empty() || all_cpus.len() <= phys_cpus.len() {
        return None;
    }
    let to_hex = |cpus: &[u32]| -> String {
        let max_cpu = *cpus.iter().max().unwrap_or(&0) as usize;
        let nbytes = (max_cpu / 8) + 1;
        let mut bytes = vec![0u8; nbytes];
        for &c in cpus {
            bytes[(c as usize) / 8] |= 1u8 << ((c as usize) % 8);
        }
        let mut hex = String::from("0x");
        for b in bytes.iter().rev() {
            hex.push_str(&format!("{b:02x}"));
        }
        hex
    };
    Some((to_hex(&phys_cpus), to_hex(&all_cpus)))
}

#[tauri::command]
pub fn engine_start(app: AppHandle, engines: State<Engines>, opts: StartOpts) -> Result<InstanceInfo, String> {
    let dir = engine_dir();
    let server = dir.join("llama-server");
    if !server.exists() {
        return Err(format!("llama-server not found at {}", server.display()));
    }
    if !PathBuf::from(&opts.model).exists() {
        return Err(format!("Model file not found: {}", opts.model));
    }

    // Stop an existing instance of the same role first.
    if let Some(mut old) = engines.0.lock().unwrap().remove(&opts.role) {
        kill_instance(&mut old);
    }

    let host = opts.host.clone().unwrap_or_else(|| "127.0.0.1".into());
    ensure_port_free(&engines, &server, &host, opts.port)?;
    let mut args: Vec<String> = vec![
        "-m".into(),
        opts.model.clone(),
        "--host".into(),
        host.clone(),
        "--port".into(),
        opts.port.to_string(),
        "--no-webui".into(),
        "--metrics".into(),
    ];
    if let Some(mm) = &opts.mmproj {
        if !mm.is_empty() {
            args.extend(["--mmproj".into(), mm.clone()]);
        }
    }
    if let Some(c) = opts.ctx {
        args.extend(["-c".into(), c.to_string()]);
    }
    if opts.cpu_only.unwrap_or(false) {
        args.extend(["-ngl".into(), "0".into(), "--no-mmproj-offload".into(), "-fit".into(), "off".into()]);
    } else if opts.cpu_moe.unwrap_or(false) {
        let ngl = opts.gpu_layers.as_deref().filter(|g| !g.is_empty() && *g != "auto").unwrap_or("99");
        args.extend(["-ngl".into(), ngl.into(), "-cmoe".into(), "-fit".into(), "off".into()]);
        if let Some(mib) = opts.moe_cache_mib {
            if mib > 0 {
                args.extend(["--moe-cache-mib".into(), mib.to_string()]);
            }
        }
        if let Some(share) = opts.moe_cache_cpu_share {
            if share > 0.0 && share <= 1.0 {
                args.extend(["--moe-cache-cpu-share".into(), format!("{share:.2}")]);
            }
        }
    } else if let Some(g) = &opts.gpu_layers {
        if !g.is_empty() && g != "auto" {
            args.extend(["-ngl".into(), g.clone()]);
        }
    }
    if !opts.cpu_only.unwrap_or(false) && !opts.cpu_moe.unwrap_or(false) {
        if let Some(m) = opts.fit_margin {
            args.extend(["-fitt".into(), m.to_string()]);
        }
    }
    if let Some(f) = &opts.flash_attn {
        args.extend(["-fa".into(), f.clone()]);
    }
    if let Some(k) = &opts.cache_k {
        args.extend(["-ctk".into(), k.clone()]);
    }
    if let Some(v) = &opts.cache_v {
        args.extend(["-ctv".into(), v.clone()]);
    }
    if let Some(t) = opts.threads {
        if t > 0 {
            args.extend(["-t".into(), t.to_string()]);
        }
    }
    if let Some(tb) = opts.threads_batch {
        if tb > 0 {
            args.extend(["-tb".into(), tb.to_string()]);
        }
    }
    if opts.pin_physical_cores.unwrap_or(false) {
        if let Some((phys_mask, all_mask)) = cpu_affinity_masks() {
            args.extend([
                "-C".into(),
                phys_mask,
                "--cpu-strict".into(),
                "1".into(),
                "--poll".into(),
                "100".into(),
                "-Cb".into(),
                all_mask,
                "--cpu-strict-batch".into(),
                "0".into(),
                "--poll-batch".into(),
                "0".into(),
            ]);
        } else {
            args.extend(["--poll".into(), "100".into(), "--poll-batch".into(), "0".into()]);
        }
    }
    if opts.backend_sampling.unwrap_or(false) {
        args.push("-bs".into());
    }
    if let Some(cr) = opts.cache_reuse {
        if cr > 0 {
            args.extend(["--cache-reuse".into(), cr.to_string()]);
        }
    }
    if let Some(p) = opts.parallel {
        if p > 0 {
            args.extend(["-np".into(), p.to_string()]);
        }
    }
    if let Some(k) = &opts.api_key {
        if !k.is_empty() {
            args.extend(["--api-key".into(), k.clone()]);
        }
    }
    if opts.embedding.unwrap_or(false) {
        args.push("--embedding".into());
    }
    if let Some(s) = &opts.spec {
        if !s.is_empty() {
            // Explicitly pass --spec-type none too: models with built-in MTP (e.g. Qwen4) auto-enable MTP otherwise.
            args.extend(["--spec-type".into(), s.clone()]);
            if s == "draft-mtp" {
                if let Some(m) = &opts.mtp {
                    if !m.is_empty() {
                        args.extend(["-md".into(), m.clone()]);
                    }
                }
                if let Some(kd) = &opts.cache_k_draft {
                    if !kd.is_empty() && kd != "auto" {
                        args.extend(["-ctkd".into(), kd.clone()]);
                    }
                }
                if let Some(vd) = &opts.cache_v_draft {
                    if !vd.is_empty() && vd != "auto" {
                        args.extend(["-ctvd".into(), vd.clone()]);
                    }
                }
                if let Some(du) = opts.draft_ubatch {
                    if du > 0 {
                        args.extend(["--spec-draft-n-ubatch".into(), du.to_string()]);
                    }
                }
            }
        }
    }
    if opts.role == "chat" {
        // old thinking text is not needed in later turns: keeps prompts short and fast
        args.push("--no-reasoning-preserve".into());
        if let Some(b) = opts.reasoning_budget {
            if b > 0 {
                args.extend([
                    "--reasoning-budget".into(),
                    b.to_string(),
                    "--reasoning-budget-message".into(),
                    "\n\nOkay, I have thought about this enough. Now I will stop thinking and give the answer.\n".into(),
                ]);
            }
        }
    }
    if opts.mmproj_cpu.unwrap_or(false) && !opts.cpu_only.unwrap_or(false) {
        args.push("--no-mmproj-offload".into());
    }
    if let Some(d) = opts.draft_max {
        if d > 0 {
            args.extend(["--spec-draft-n-max".into(), d.to_string()]);
        }
    }
    if let Some(u) = opts.ubatch {
        if u > 0 {
            args.extend(["-ub".into(), u.to_string()]);
        }
    }
    if let Some(a) = &opts.alias {
        args.extend(["-a".into(), a.clone()]);
    }
    if opts.mlock.unwrap_or(false) {
        // llama.cpp >= 1.1 replaced --mlock with --load-mode
        args.extend(["-lm".into(), "mmap+mlock".into()]);
    }
    if let Some(extra) = &opts.extra {
        args.extend(extra.iter().filter(|s| !s.is_empty()).cloned());
    }

    spawn_server(app, engines.inner(), &opts.role, &server, &dir, args, opts.port, &opts.model, host, "llama-server")
}

/// Starts a server process for `role`, streams its output as `engine-log` events and reports
/// a crash as `engine-exit`. Shared by llama-server and sd-server.
#[allow(clippy::too_many_arguments)]
pub fn spawn_server(
    app: AppHandle,
    engines: &Engines,
    role: &str,
    server: &PathBuf,
    dir: &PathBuf,
    args: Vec<String>,
    port: u16,
    model: &str,
    host: String,
    label: &str,
) -> Result<InstanceInfo, String> {
    let mut cmd = Command::new(server);
    cmd.args(&args)
        .current_dir(dir)
        .env("LD_LIBRARY_PATH", dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if label == "llama-server" {
        cmd.env("GGML_CUDA_REGISTER_HOST", "1")
            .env("GGML_CUDA_GRAPH_OPT", "1");
    }
    // Make sure the server dies with the app (never leave VRAM occupied).
    unsafe {
        cmd.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(|e| format!("Failed to start {label}: {e}"))?;

    let role = role.to_string();
    let _ = app.emit("engine-log", LogEvent { role: role.clone(), line: format!("$ {label} {}", args.join(" ")) });
    for stream in [child.stdout.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>), child.stderr.take().map(|s| Box::new(s) as Box<dyn std::io::Read + Send>)]
        .into_iter()
        .flatten()
    {
        let app2 = app.clone();
        let role2 = role.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                let _ = app2.emit("engine-log", LogEvent { role: role2.clone(), line });
            }
        });
    }

    let info = InstanceInfo {
        role: role.clone(),
        port,
        model: model.to_string(),
        pid: child.id(),
        started: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        host,
    };
    engines.0.lock().unwrap().insert(role.clone(), Instance { child, info: info.clone() });

    // Watch for the process exiting on its own (crash, OOM...).
    let map = engines.0.clone();
    let pid = info.pid;
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(500));
        let mut guard = map.lock().unwrap();
        match guard.get_mut(&role) {
            Some(inst) if inst.info.pid == pid => {
                if let Ok(Some(status)) = inst.child.try_wait() {
                    guard.remove(&role);
                    drop(guard);
                    let _ = app.emit("engine-exit", ExitEvent { role: role.clone(), code: status.code() });
                    return;
                }
            }
            _ => return, // replaced or stopped
        }
    });

    Ok(info)
}

/// Stops the instance of `role` if one is running.
pub fn stop_role(engines: &Engines, role: &str) {
    let old = engines.0.lock().unwrap().remove(role);
    if let Some(mut old) = old {
        kill_instance(&mut old);
    }
}

#[tauri::command]
pub fn engine_stop(engines: State<Engines>, role: String) -> bool {
    let inst = engines.0.lock().unwrap().remove(&role);
    match inst {
        Some(mut i) => {
            kill_instance(&mut i);
            true
        }
        None => false,
    }
}

#[tauri::command]
pub fn engine_list(engines: State<Engines>) -> Vec<InstanceInfo> {
    engines.0.lock().unwrap().values().map(|i| i.info.clone()).collect()
}

fn port_free(host: &str, port: u16) -> bool {
    let h = if host == "0.0.0.0" || host.is_empty() { "0.0.0.0" } else { host };
    std::net::TcpListener::bind((h, port)).is_ok()
}

/// llama-server processes started from NiceAI's engine folder that this NiceAI does not manage
/// (left over from a crash or an update restart).
fn leftover_engines(engines: &Engines, server: &PathBuf) -> Vec<i32> {
    let ours: Vec<u32> = engines.0.lock().unwrap().values().map(|i| i.child.id()).collect();
    let target = std::fs::canonicalize(server).unwrap_or_else(|_| server.clone());
    let me = std::process::id();
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir("/proc") {
        for e in rd.flatten() {
            let Ok(pid) = e.file_name().to_string_lossy().parse::<u32>() else { continue };
            if pid == me || ours.contains(&pid) {
                continue;
            }
            // only processes of this user (others' /proc/<pid>/exe can't be read anyway)
            if let Ok(exe) = std::fs::read_link(e.path().join("exe")) {
                let exe = PathBuf::from(exe.to_string_lossy().trim_end_matches(" (deleted)"));
                if exe == target {
                    out.push(pid as i32);
                }
            }
        }
    }
    out
}

/// Make sure `port` is free before starting a server on it: stop leftover NiceAI engines, give a
/// shutting-down one a few seconds, and otherwise explain who is in the way.
fn ensure_port_free(engines: &Engines, server: &PathBuf, host: &str, port: u16) -> Result<(), String> {
    if port_free(host, port) {
        return Ok(());
    }
    let left = leftover_engines(engines, server);
    for pid in &left {
        unsafe {
            libc::kill(*pid, libc::SIGTERM);
        }
    }
    // a stopping leftover engine gets a few seconds; anything else only a short grace period
    let limit = std::time::Duration::from_millis(if left.is_empty() { 1500 } else { 8000 });
    let t0 = std::time::Instant::now();
    while t0.elapsed() < limit {
        std::thread::sleep(std::time::Duration::from_millis(250));
        if port_free(host, port) {
            return Ok(());
        }
        if t0.elapsed() > std::time::Duration::from_secs(4) {
            for pid in &left {
                unsafe {
                    libc::kill(*pid, libc::SIGKILL);
                }
            }
        }
    }
    Err(if left.is_empty() {
        format!("Port {port} is already used by another program, so the model can't start. Close that program, or choose another port in Settings → Local API.")
    } else {
        format!("An old NiceAI engine is still holding port {port} and did not stop. Restart your PC, or choose another port in Settings → Local API.")
    })
}

pub fn stop_all(engines: &Engines) {
    let mut map = engines.0.lock().unwrap();
    for (_, mut inst) in map.drain() {
        kill_instance(&mut inst);
    }
}

#[cfg(test)]
mod port_tests {
    use super::*;

    fn hold_port(exe: &std::path::Path, port: u16) -> std::process::Child {
        let c = Command::new(exe)
            .args(["-c", &format!("import socket,time; s=socket.socket(); s.bind(('127.0.0.1',{port})); s.listen(); time.sleep(60)")])
            .spawn()
            .unwrap();
        std::thread::sleep(std::time::Duration::from_millis(600));
        c
    }

    #[test]
    fn frees_port_from_leftover_engine_but_not_from_other_programs() {
        let dir = std::env::temp_dir().join(format!("niceai-porttest-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // stand-in for a leftover llama-server: a process whose executable IS <engine dir>/llama-server
        let fake = dir.join("llama-server");
        std::fs::copy("/usr/bin/python3", &fake).unwrap();
        let engines = Engines::default();

        let mut leftover = hold_port(&fake, 18686);
        assert!(!port_free("127.0.0.1", 18686));
        let r = ensure_port_free(&engines, &fake, "127.0.0.1", 18686);
        assert!(r.is_ok(), "leftover engine should be stopped: {r:?}");
        assert!(leftover.wait().is_ok());
        println!("OK: leftover engine stopped, port free again");

        // another program on the port must NOT be killed
        let mut other = hold_port(std::path::Path::new("/usr/bin/python3"), 18687);
        let t0 = std::time::Instant::now();
        let r = ensure_port_free(&engines, &fake, "127.0.0.1", 18687);
        assert!(r.as_ref().unwrap_err().contains("another program"), "{r:?}");
        assert!(matches!(other.try_wait(), Ok(None)), "other program must still run");
        println!("OK: other program left alone, message after {:?}: {}", t0.elapsed(), r.unwrap_err());
        let _ = other.kill();
        let _ = other.wait();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
