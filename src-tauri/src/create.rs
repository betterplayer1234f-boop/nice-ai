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

const PATH_FLAGS: [&str; 18] = [
    "-m",
    "--model",
    "--diffusion-model",
    "--vae",
    "--llm",
    "--llm_vision",
    "--t5xxl",
    "--clip_l",
    "--clip_g",
    "--audio-vae",
    "--audio-encoder",
    "--clip_vision",
    "--high-noise-diffusion-model",
    "--uncond-diffusion-model",
    "--embeddings-connectors",
    "--taesd",
    "--control-net",
    "--motion-module",
];

#[tauri::command]
pub fn sd_start(app: AppHandle, engines: State<Engines>, opts: SdStartOpts) -> Result<InstanceInfo, String> {
    let dir = sd_dir();
    let server = dir.join("sd-server");
    if !server.exists() {
        return Err(format!("sd-server not found at {}", server.display()));
    }
    let mut args = opts.args.clone();
    let mut i = 0;
    while i + 1 < args.len() {
        if PATH_FLAGS.contains(&args[i].as_str()) {
            let expanded = crate::models::expand(&args[i + 1]);
            if !PathBuf::from(&expanded).exists() {
                return Err(format!("Model file not found: {}", expanded));
            }
            args[i + 1] = expanded;
            i += 2;
        } else {
            i += 1;
        }
    }
    stop_role(engines.inner(), "image");
    args.extend(["--listen-ip".into(), "127.0.0.1".into(), "--listen-port".into(), opts.port.to_string()]);
    spawn_server(app, engines.inner(), "image", &server, &dir, args, opts.port, &opts.model, "127.0.0.1".into(), "sd-server")
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ScannedCreateModel {
    pub id: String,
    pub name: String,
    pub kind: String, // "image" | "video"
    pub mode: String, // "full" | "split"
    pub model_path: String,
    pub high_noise_path: Option<String>,
    pub vae_path: Option<String>,
    pub audio_vae_path: Option<String>,
    pub llm_path: Option<String>,
    pub llm_vision_path: Option<String>,
    pub t5xxl_path: Option<String>,
    pub clip_l_path: Option<String>,
    pub clip_g_path: Option<String>,
    pub clip_vision_path: Option<String>,
    pub motion_module_path: Option<String>,
    pub embeddings_connectors_path: Option<String>,
    pub size_bytes: u64,
    pub audio: bool,
    pub dir: String,
}

fn is_model_ext(p: &std::path::Path) -> bool {
    matches!(
        p.extension().and_then(|e| e.to_str()).map(|s| s.to_lowercase()).as_deref(),
        Some("gguf" | "safetensors" | "ckpt" | "pt")
    )
}

fn is_video_hint(s: &str) -> bool {
    let l = s.to_lowercase();
    ["wan", "ltx", "hunyuan", "cogvideo", "mochi", "skyreels", "framepack", "animatediff", "ti2v", "t2v", "i2v", "v2v", "video"]
        .iter()
        .any(|k| l.contains(k))
}

fn clean_name(s: &str) -> String {
    let stem = std::path::Path::new(s).file_stem().and_then(|x| x.to_str()).unwrap_or(s);
    stem.replace(['_', '-'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn classify_aux(name_lower: &str) -> Option<&'static str> {
    if name_lower.contains("audio") && name_lower.contains("vae") {
        return Some("audio_vae");
    }
    if name_lower.contains("mmproj") {
        return Some("llm_vision");
    }
    if name_lower.contains("clip_vision") || name_lower.contains("clip-vision") || name_lower.contains("siglip") {
        return Some("clip_vision");
    }
    if name_lower.contains("embeddings") && name_lower.contains("connector") {
        return Some("embeddings_connectors");
    }
    if name_lower.contains("motion") && (name_lower.contains("module") || name_lower.contains("mm_sd") || name_lower.contains("animatediff")) {
        return Some("motion_module");
    }
    if name_lower.contains("vae") || name_lower == "ae.safetensors" || name_lower.starts_with("ae.") || name_lower.starts_with("taesd") {
        return Some("vae");
    }
    if name_lower.contains("t5xxl") || name_lower.contains("t5-xxl") || name_lower.contains("t5_xxl") || name_lower.contains("umt5") {
        return Some("t5xxl");
    }
    if name_lower.contains("clip_l") || name_lower.contains("clip-l") {
        return Some("clip_l");
    }
    if name_lower.contains("clip_g") || name_lower.contains("clip-g") {
        return Some("clip_g");
    }
    if name_lower.contains("high_noise") || name_lower.contains("high-noise") || name_lower.contains("highnoise") {
        return Some("high_noise");
    }
    if name_lower.contains("text_encoder") || name_lower.contains("text-encoder") || name_lower.contains("gemma") || name_lower.contains("mistral") || name_lower.contains("llama") {
        return Some("llm");
    }
    None
}

fn scan_folder(dir: &std::path::Path, out: &mut Vec<ScannedCreateModel>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<(PathBuf, String, u64)> = vec![];
    for e in rd.flatten() {
        let p = e.path();
        if p.is_file() && is_model_ext(&p) {
            let name = e.file_name().to_string_lossy().to_string();
            let sz = e.metadata().map(|m| m.len()).unwrap_or(0);
            files.push((p, name, sz));
        }
    }
    if files.is_empty() {
        return;
    }
    let dir_name = dir.file_name().and_then(|x| x.to_str()).unwrap_or("").to_string();
    let dir_str = dir.to_string_lossy().to_string();

    let mut vae: Option<(String, u64)> = None;
    let mut audio_vae: Option<(String, u64)> = None;
    let mut llm: Option<(String, u64)> = None;
    let mut llm_vision: Option<(String, u64)> = None;
    let mut t5xxl: Option<(String, u64)> = None;
    let mut clip_l: Option<(String, u64)> = None;
    let mut clip_g: Option<(String, u64)> = None;
    let mut clip_vision: Option<(String, u64)> = None;
    let mut motion_module: Option<(String, u64)> = None;
    let mut embeddings_connectors: Option<(String, u64)> = None;
    let mut high_noise: Option<(String, u64)> = None;
    let mut mains: Vec<(PathBuf, String, u64)> = vec![];

    for (p, name, sz) in files {
        let low = name.to_lowercase();
        let ps = p.to_string_lossy().to_string();
        match classify_aux(&low) {
            Some("audio_vae") => audio_vae = Some((ps, sz)),
            Some("vae") => vae = Some((ps, sz)),
            Some("llm_vision") => llm_vision = Some((ps, sz)),
            Some("clip_vision") => clip_vision = Some((ps, sz)),
            Some("embeddings_connectors") => embeddings_connectors = Some((ps, sz)),
            Some("motion_module") => motion_module = Some((ps, sz)),
            Some("t5xxl") => t5xxl = Some((ps, sz)),
            Some("clip_l") => clip_l = Some((ps, sz)),
            Some("clip_g") => clip_g = Some((ps, sz)),
            Some("high_noise") => high_noise = Some((ps, sz)),
            Some("llm") => llm = Some((ps, sz)),
            _ => mains.push((p, name, sz)),
        }
    }

    // Special case: Qwen-Image folders have both diffusion model and Qwen LLM text encoder (both named qwen-image...).
    if llm.is_none() && mains.len() >= 2 && llm_vision.is_some() {
        if let Some(pos) = mains.iter().position(|(_, n, _)| {
            let l = n.to_lowercase();
            l.contains("uncensored") || l.contains("instruct") || l.contains("vl")
        }) {
            let (p, _, sz) = mains.remove(pos);
            llm = Some((p.to_string_lossy().to_string(), sz));
        }
    }

    let has_aux = vae.is_some()
        || audio_vae.is_some()
        || llm.is_some()
        || llm_vision.is_some()
        || t5xxl.is_some()
        || clip_l.is_some()
        || clip_g.is_some()
        || clip_vision.is_some()
        || high_noise.is_some()
        || motion_module.is_some()
        || embeddings_connectors.is_some();

    let aux_bytes = [&vae, &audio_vae, &llm, &llm_vision, &t5xxl, &clip_l, &clip_g, &clip_vision, &high_noise, &motion_module, &embeddings_connectors]
        .iter()
        .filter_map(|x| x.as_ref().map(|(_, s)| *s))
        .sum::<u64>();

    for (p, name, sz) in mains {
        let ps = p.to_string_lossy().to_string();
        let kind = if motion_module.is_some() || audio_vae.is_some() || is_video_hint(&name) || is_video_hint(&dir_name) {
            "video"
        } else {
            "image"
        };
        out.push(ScannedCreateModel {
            id: format!("local:{ps}"),
            name: clean_name(&name),
            kind: kind.into(),
            mode: if has_aux { "split".into() } else { "full".into() },
            model_path: ps,
            high_noise_path: high_noise.as_ref().map(|(s, _)| s.clone()),
            vae_path: vae.as_ref().map(|(s, _)| s.clone()),
            audio_vae_path: audio_vae.as_ref().map(|(s, _)| s.clone()),
            llm_path: llm.as_ref().map(|(s, _)| s.clone()),
            llm_vision_path: llm_vision.as_ref().map(|(s, _)| s.clone()),
            t5xxl_path: t5xxl.as_ref().map(|(s, _)| s.clone()),
            clip_l_path: clip_l.as_ref().map(|(s, _)| s.clone()),
            clip_g_path: clip_g.as_ref().map(|(s, _)| s.clone()),
            clip_vision_path: clip_vision.as_ref().map(|(s, _)| s.clone()),
            motion_module_path: motion_module.as_ref().map(|(s, _)| s.clone()),
            embeddings_connectors_path: embeddings_connectors.as_ref().map(|(s, _)| s.clone()),
            size_bytes: sz + if has_aux { aux_bytes } else { 0 },
            audio: audio_vae.is_some(),
            dir: dir_str.clone(),
        });
    }
}

/// Scans create model folders for standalone checkpoints and split diffusion model folders.
#[tauri::command]
pub async fn sd_scan_models(dirs: Vec<String>) -> Vec<ScannedCreateModel> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = vec![];
        let mut visited = std::collections::HashSet::<PathBuf>::new();
        for d in dirs {
            let root = PathBuf::from(crate::models::expand(&d));
            if !root.exists() {
                continue;
            }
            let mut queue = vec![(root, 0usize)];
            while let Some((cur, depth)) = queue.pop() {
                let canon = cur.canonicalize().unwrap_or_else(|_| cur.clone());
                if !visited.insert(canon) {
                    continue;
                }
                scan_folder(&cur, &mut out);
                if depth < 2 {
                    if let Ok(rd) = std::fs::read_dir(&cur) {
                        for e in rd.flatten() {
                            let p = e.path();
                            if p.is_dir() && !e.file_name().to_string_lossy().starts_with('.') {
                                queue.push((p, depth + 1));
                            }
                        }
                    }
                }
            }
        }
        out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        out
    })
    .await
    .unwrap_or_default()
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
