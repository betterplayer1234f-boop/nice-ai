//! Live system stats: GPU (nvidia-smi), RAM, CPU.

use serde::Serialize;
use std::process::Command;
use std::sync::Mutex;

#[derive(Serialize, Default)]
pub struct Gpu {
    name: String,
    util: f32,
    mem_used: u64,
    mem_total: u64,
    temp: f32,
    power: f32,
}

#[derive(Serialize, Default)]
pub struct Stats {
    gpu: Option<Gpu>,
    ram_total: u64,
    ram_used: u64,
    ram_available: u64,
    swap_total: u64,
    swap_used: u64,
    cpu: f32,
    cpu_threads: usize,
    cpu_name: String,
}

static PREV_CPU: Mutex<Option<(u64, u64)>> = Mutex::new(None);

fn read_cpu() -> f32 {
    let Ok(s) = std::fs::read_to_string("/proc/stat") else { return 0.0 };
    let Some(line) = s.lines().next() else { return 0.0 };
    let v: Vec<u64> = line.split_whitespace().skip(1).filter_map(|x| x.parse().ok()).collect();
    if v.len() < 5 {
        return 0.0;
    }
    let idle = v[3] + v.get(4).copied().unwrap_or(0);
    let total: u64 = v.iter().sum();
    let mut prev = PREV_CPU.lock().unwrap();
    let pct = match *prev {
        Some((pt, pi)) if total > pt => {
            let dt = (total - pt) as f32;
            let di = idle.saturating_sub(pi) as f32;
            ((dt - di) / dt * 100.0).clamp(0.0, 100.0)
        }
        _ => 0.0,
    };
    *prev = Some((total, idle));
    pct
}

fn meminfo() -> (u64, u64, u64, u64) {
    let s = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
    let get = |k: &str| -> u64 {
        s.lines()
            .find(|l| l.starts_with(k))
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|x| x.parse::<u64>().ok())
            .unwrap_or(0)
            * 1024
    };
    (get("MemTotal:"), get("MemAvailable:"), get("SwapTotal:"), get("SwapFree:"))
}

fn gpu() -> Option<Gpu> {
    let out = Command::new("nvidia-smi")
        .args([
            "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw",
            "--format=csv,noheader,nounits",
        ])
        .output()
        .ok()?;
    let s = String::from_utf8_lossy(&out.stdout);
    let line = s.lines().next()?;
    let p: Vec<&str> = line.split(',').map(|x| x.trim()).collect();
    if p.len() < 6 {
        return None;
    }
    let f = |x: &str| x.parse::<f32>().unwrap_or(0.0);
    Some(Gpu {
        name: p[0].to_string(),
        util: f(p[1]),
        mem_used: (f(p[2]) as u64) * 1024 * 1024,
        mem_total: (f(p[3]) as u64) * 1024 * 1024,
        temp: f(p[4]),
        power: f(p[5]),
    })
}

fn cpu_name() -> String {
    std::fs::read_to_string("/proc/cpuinfo")
        .ok()
        .and_then(|s| s.lines().find(|l| l.starts_with("model name")).map(|l| l.split(':').nth(1).unwrap_or("").trim().to_string()))
        .unwrap_or_default()
}

#[tauri::command]
pub async fn sys_stats() -> Stats {
    tauri::async_runtime::spawn_blocking(|| {
        let (total, avail, st, sf) = meminfo();
        Stats {
            gpu: gpu(),
            ram_total: total,
            ram_used: total.saturating_sub(avail),
            ram_available: avail,
            swap_total: st,
            swap_used: st.saturating_sub(sf),
            cpu: read_cpu(),
            cpu_threads: std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
            cpu_name: cpu_name(),
        }
    })
    .await
    .unwrap_or_default()
}
