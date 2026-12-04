//! Image and video generation: runs stable-diffusion.cpp's `sd-server` as the "image" role
//! and talks to its async job API (`/sdcpp/v1/...`).

use crate::engine::{data_dir, spawn_server, stop_role, Engines, InstanceInfo};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, State};

pub fn sd_dir() -> PathBuf {
    data_dir().join("engine/sd/current")
}

#[derive(Serialize)]
pub struct SdInfo {
    dir: String,
    installed: bool,
}

#[tauri::command]
pub fn sd_info() -> SdInfo {
    let dir = sd_dir();
    SdInfo { installed: dir.join("sd-server").exists(), dir: dir.to_string_lossy().into() }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SdStartOpts {
    pub port: u16,
    /// Shown in the engine list (e.g. the diffusion model path).
    pub model: String,
    /// Model and memory arguments (paths are checked before the start).
    pub args: Vec<String>,
}

const PATH_FLAGS: [&str; 9] = [
    "--diffusion-model",
    "--vae",
    "--llm",
    "--llm_vision",
    "--t5xxl",
    "--audio-vae",
    "--clip_vision",
    "--high-noise-diffusion-model",
    "--embeddings-connectors",
];

#[tauri::command]
pub fn sd_start(app: AppHandle, engines: State<Engines>, opts: SdStartOpts) -> Result<InstanceInfo, String> {
    let dir = sd_dir();
    let server = dir.join("sd-server");
    if !server.exists() {
        return Err(format!("sd-server not found at {}", server.display()));
    }
    for w in opts.args.windows(2) {
        if PATH_FLAGS.contains(&w[0].as_str()) && !PathBuf::from(&w[1]).exists() {
            return Err(format!("Model file not found: {}", w[1]));
        }
    }
    stop_role(engines.inner(), "image");
    let mut args = opts.args.clone();
    args.extend(["--listen-ip".into(), "127.0.0.1".into(), "--listen-port".into(), opts.port.to_string()]);
    spawn_server(app, engines.inner(), "image", &server, &dir, args, opts.port, &opts.model, "127.0.0.1".into(), "sd-server")
}

#[derive(Serialize)]
pub struct HttpOut {
    status: u16,
    body: String,
}

/// Small HTTP helper for the sd-server API (keeps CORS out of the picture).
#[tauri::command]
pub async fn sd_http(port: u16, method: String, path: String, body: Option<String>) -> Result<HttpOut, String> {
    let url = format!("http://127.0.0.1:{port}{path}");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(if path.contains("/models/load") { 1800 } else { 60 }))
        .build()
        .map_err(|e| e.to_string())?;
    let req = if method.eq_ignore_ascii_case("POST") {
        client.post(&url).header("Content-Type", "application/json").body(body.unwrap_or_default())
    } else {
        client.get(&url)
    };
    let res = req.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let body = res.text().await.map_err(|e| e.to_string())?;
    Ok(HttpOut { status, body })
}

#[derive(Serialize)]
pub struct SavedOut {
    paths: Vec<String>,
    seeds: Vec<Option<i64>>,
    fps: Option<f64>,
    frames: Option<i64>,
    elapsed_ms: Option<i64>,
}

fn seed_of(v: &serde_json::Value) -> Option<i64> {
    v.get("generation_info").and_then(|g| g.get("seed").or_else(|| g.get("sample").and_then(|s| s.get("seed")))).and_then(|s| s.as_i64())
}

/// Fetches a finished job and writes its images or video into `out_dir` (`<stem>.png`,
/// `<stem>-2.png` … or `<stem>.webm`). Decoding happens here so large videos never cross the IPC bridge as JSON numbers.
#[tauri::command]
pub async fn sd_save(port: u16, job_id: String, out_dir: String, stem: String) -> Result<SavedOut, String> {
    let url = format!("http://127.0.0.1:{port}/sdcpp/v1/jobs/{}", urlencoding::encode(&job_id));
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(120)).build().map_err(|e| e.to_string())?;
    let job: serde_json::Value = client.get(&url).send().await.map_err(|e| e.to_string())?.json().await.map_err(|e| e.to_string())?;
    if job.get("status").and_then(|s| s.as_str()) != Some("completed") {
        return Err(job.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()).unwrap_or("job is not finished").to_string());
    }
    let result = job.get("result").cloned().unwrap_or_default();
    let dir = PathBuf::from(crate::models::expand(&out_dir));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let b64 = base64::engine::general_purpose::STANDARD;
    let elapsed_ms = match (job.get("started").and_then(|v| v.as_i64()), job.get("completed").and_then(|v| v.as_i64())) {
        (Some(a), Some(b)) => Some(b - a),
        _ => None,
    };
    let mut out = SavedOut { paths: vec![], seeds: vec![], fps: None, frames: None, elapsed_ms };
    if let Some(images) = result.get("images").and_then(|i| i.as_array()) {
        let ext = result.get("output_format").and_then(|f| f.as_str()).unwrap_or("png").to_string();
        for (i, img) in images.iter().enumerate() {
            let Some(data) = img.get("b64_json").and_then(|d| d.as_str()) else { continue };
            let bytes = b64.decode(data.trim()).map_err(|e| e.to_string())?;
            let name = if i == 0 { format!("{stem}.{ext}") } else { format!("{stem}-{}.{ext}", i + 1) };
            let p = dir.join(name);
            std::fs::write(&p, bytes).map_err(|e| e.to_string())?;
            out.paths.push(p.to_string_lossy().into());
            out.seeds.push(seed_of(img));
        }
    } else if let Some(data) = result.get("b64_json").and_then(|d| d.as_str()) {
        let ext = result.get("output_format").and_then(|f| f.as_str()).unwrap_or("webm").to_string();
        let bytes = b64.decode(data.trim()).map_err(|e| e.to_string())?;
        let p = dir.join(format!("{stem}.{ext}"));
        std::fs::write(&p, bytes).map_err(|e| e.to_string())?;
        out.paths.push(p.to_string_lossy().into());
        out.seeds.push(seed_of(&result));
        out.fps = result.get("fps").and_then(|v| v.as_f64());
        out.frames = result.get("frame_count").and_then(|v| v.as_i64());
    }
    if out.paths.is_empty() {
        return Err("the job finished without a result".into());
    }
    Ok(out)
}

/// Reads a file as a base64 data URL (used to send input images to sd-server).
#[tauri::command]
pub fn file_data_url(path: String) -> Result<String, String> {
    let p = crate::models::expand(&path);
    let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
    let lower = p.to_lowercase();
    let mime = if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else {
        "image/png"
    };
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

/// Deletes a generated file (only inside the output folder the app uses).
#[tauri::command]
pub fn delete_output(path: String, out_dir: String) -> Result<(), String> {
    let p = std::fs::canonicalize(crate::models::expand(&path)).map_err(|e| e.to_string())?;
    let root = std::fs::canonicalize(crate::models::expand(&out_dir)).map_err(|e| e.to_string())?;
    if !p.starts_with(&root) {
        return Err("not an output file".into());
    }
    std::fs::remove_file(p).map_err(|e| e.to_string())
}
