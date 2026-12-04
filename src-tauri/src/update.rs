//! Self-update from GitHub Releases.
//! - .deb install (/usr/bin/niceai): downloads the new .deb and installs it with pkexec (the system asks for the password once).
//! - personal install (a binary in a folder the user can write, e.g. ~/.local/share/niceai/bin): replaces the binary directly.
//! Every download is checked against the SHA-256 that GitHub lists for the release asset.

use futures_util::StreamExt;
use serde::Serialize;
use serde_json::Value;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

pub const REPO: &str = "betterplayer1234f-boop/nice-ai";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    current: String,
    latest: String,
    available: bool,
    notes: String,
    published: String,
    page: String,
    /// how this copy would update: "deb" | "binary" | "manual"
    method: String,
}

#[derive(Serialize, Clone)]
struct Progress {
    received: u64,
    total: u64,
    phase: String,
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!("NiceAI/{VERSION} (+https://github.com/{REPO})"))
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .unwrap()
}

/// "1.10.2" > "1.9.0"
fn newer(latest: &str, current: &str) -> bool {
    let parse = |v: &str| -> Vec<u64> { v.trim_start_matches('v').split(['.', '-']).take(3).map(|p| p.parse().unwrap_or(0)).collect() };
    parse(latest) > parse(current)
}

fn exe() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|p| std::fs::canonicalize(p).ok())
}

fn method() -> &'static str {
    let Some(p) = exe() else { return "manual" };
    if p.starts_with("/usr/") {
        return if which("pkexec") && which("apt-get") { "deb" } else { "manual" };
    }
    let dir = p.parent().map(|d| d.to_path_buf()).unwrap_or_default();
    let probe = dir.join(".niceai-write-test");
    match std::fs::write(&probe, b"") {
        Ok(_) => {
            let _ = std::fs::remove_file(probe);
            // never replace a development build
            if p.to_string_lossy().contains("/target/") { "manual" } else { "binary" }
        }
        Err(_) => "manual",
    }
}

fn which(cmd: &str) -> bool {
    std::env::var("PATH").unwrap_or_default().split(':').any(|d| PathBuf::from(d).join(cmd).is_file())
}

async fn latest_release() -> Result<Value, String> {
    let r = client()
        .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("could not reach GitHub: {e}"))?;
    if r.status().as_u16() == 404 {
        return Err("no release published yet".into());
    }
    if !r.status().is_success() {
        return Err(format!("GitHub answered {}", r.status()));
    }
    r.json::<Value>().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_check() -> Result<UpdateInfo, String> {
    let rel = latest_release().await?;
    let latest = rel["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
    Ok(UpdateInfo {
        available: !latest.is_empty() && newer(&latest, VERSION),
        current: VERSION.into(),
        latest,
        notes: rel["body"].as_str().unwrap_or("").chars().take(4000).collect(),
        published: rel["published_at"].as_str().unwrap_or("").into(),
        page: rel["html_url"].as_str().unwrap_or("").into(),
        method: method().into(),
    })
}

/// Download `asset` to `dest`, report progress, verify GitHub's SHA-256.
async fn fetch_asset(app: &AppHandle, asset: &Value, dest: &PathBuf) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let url = asset["browser_download_url"].as_str().ok_or("asset has no URL")?;
    let want = asset["digest"].as_str().and_then(|d| d.strip_prefix("sha256:")).map(|s| s.to_lowercase());
    let resp = client().get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("download failed: {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut f = tokio::fs::File::create(dest).await.map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut got = 0u64;
    let mut stream = resp.bytes_stream();
    let mut last = std::time::Instant::now();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        hasher.update(&chunk);
        f.write_all(&chunk).await.map_err(|e| e.to_string())?;
        got += chunk.len() as u64;
        if last.elapsed().as_millis() > 150 {
            last = std::time::Instant::now();
            let _ = app.emit("update-progress", Progress { received: got, total, phase: "download".into() });
        }
    }
    f.flush().await.map_err(|e| e.to_string())?;
    drop(f);
    let have = format!("{:x}", hasher.finalize());
    match want {
        Some(w) if w != have => {
            let _ = tokio::fs::remove_file(dest).await;
            Err("the download is damaged (checksum mismatch) – nothing was installed".into())
        }
        Some(_) => Ok(()),
        None => Err("GitHub listed no checksum for this file – not installing it".into()),
    }
}

/// Download and install the latest release. The app has to restart afterwards (`update_restart`).
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<String, String> {
    let rel = latest_release().await?;
    let latest = rel["tag_name"].as_str().unwrap_or("").trim_start_matches('v').to_string();
    if !newer(&latest, VERSION) {
        return Err(format!("already up to date ({VERSION})"));
    }
    let assets = rel["assets"].as_array().cloned().unwrap_or_default();
    let find = |pred: &dyn Fn(&str) -> bool| assets.iter().find(|a| pred(a["name"].as_str().unwrap_or(""))).cloned();
    let tmp = crate::engine::data_dir().join("tmp");
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    match method() {
        "deb" => {
            let a = find(&|n| n.ends_with("_amd64.deb")).ok_or("this release has no .deb")?;
            let dest = tmp.join(a["name"].as_str().unwrap_or("niceai.deb"));
            fetch_asset(&app, &a, &dest).await?;
            let _ = app.emit("update-progress", Progress { received: 0, total: 0, phase: "install".into() });
            let d = dest.clone();
            let out = tauri::async_runtime::spawn_blocking(move || {
                std::process::Command::new("pkexec").args(["apt-get", "install", "-y", "--allow-downgrades"]).arg(&d).output()
            })
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
            let _ = std::fs::remove_file(&dest);
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr);
                return Err(if out.status.code() == Some(126) || out.status.code() == Some(127) {
                    "update cancelled (no password given)".into()
                } else {
                    format!("installing failed: {}", err.lines().last().unwrap_or("unknown error"))
                });
            }
        }
        "binary" => {
            let a = find(&|n| n == "niceai-linux-x86_64").ok_or("this release has no Linux binary")?;
            let target = exe().ok_or("cannot find the running program")?;
            let dest = target.with_file_name(".niceai-update");
            fetch_asset(&app, &a, &dest).await?;
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
            // keep the previous version next to it, then swap atomically (a running binary can be replaced on Linux)
            let _ = std::fs::copy(&target, target.with_file_name("niceai.previous"));
            std::fs::rename(&dest, &target).map_err(|e| format!("could not replace the program: {e}"))?;
        }
        _ => return Err(format!("this copy can't update itself – download {latest} from github.com/{REPO}/releases")),
    }
    Ok(latest)
}

/// Restart into the new version. Tauri's restart skips the normal exit handler, so stop the model
/// engines, servers, browser and terminals here first — otherwise the old engine still holds its
/// port (and VRAM) when the new NiceAI loads a model.
#[tauri::command]
pub fn update_restart(
    app: AppHandle,
    engines: tauri::State<crate::engine::Engines>,
    procs: tauri::State<crate::procs::Procs>,
    browsers: tauri::State<crate::browser::Browsers>,
    terms: tauri::State<crate::code::Terms>,
) {
    crate::engine::stop_all(&engines);
    crate::procs::stop_all(&procs);
    crate::browser::stop_all(&browsers);
    crate::code::close_all(&terms);
    app.restart();
}

#[cfg(test)]
mod tests {
    #[test]
    fn version_order() {
        assert!(super::newer("1.1.0", "1.0.0"));
        assert!(super::newer("v1.10.0", "1.9.3"));
        assert!(!super::newer("1.0.0", "1.0.0"));
        assert!(!super::newer("0.9.9", "1.0.0"));
        assert!(super::newer("2.0.0", "1.99.99"));
    }
}
