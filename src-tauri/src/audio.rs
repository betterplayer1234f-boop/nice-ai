//! Microphone recording and audio playback through PipeWire, plus espeak-ng fallback voice.

use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

static REC: Mutex<Option<(Child, String)>> = Mutex::new(None);
static PLAY: Mutex<Option<Child>> = Mutex::new(None);

fn tmp(name: &str) -> String {
    let dir = crate::engine::data_dir().join("tmp");
    let _ = std::fs::create_dir_all(&dir);
    dir.join(name).to_string_lossy().into_owned()
}

#[tauri::command]
pub fn rec_start() -> Result<(), String> {
    let mut g = REC.lock().unwrap();
    if let Some((mut c, _)) = g.take() {
        let _ = c.kill();
        let _ = c.wait();
    }
    let path = tmp("rec.wav");
    let _ = std::fs::remove_file(&path);
    let child = Command::new("pw-record")
        .args(["--rate", "16000", "--channels", "1", "--format", "s16", &path])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("pw-record: {e}"))?;
    *g = Some((child, path));
    Ok(())
}

#[tauri::command]
pub fn rec_stop() -> Result<tauri::ipc::Response, String> {
    let Some((mut c, path)) = REC.lock().unwrap().take() else {
        return Err("not recording".into());
    };
    unsafe {
        libc::kill(c.id() as i32, libc::SIGINT);
    }
    for _ in 0..30 {
        if let Ok(Some(_)) = c.try_wait() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let _ = c.kill();
    let _ = c.wait();
    let data = std::fs::read(&path).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(data))
}

#[tauri::command]
pub fn rec_cancel() {
    if let Some((mut c, _)) = REC.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

#[tauri::command]
pub fn play_audio(data: Vec<u8>) -> Result<(), String> {
    stop_audio();
    let path = tmp("play.wav");
    std::fs::write(&path, data).map_err(|e| e.to_string())?;
    let child = Command::new("pw-play")
        .arg(&path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("pw-play: {e}"))?;
    *PLAY.lock().unwrap() = Some(child);
    Ok(())
}

#[tauri::command]
pub fn audio_playing() -> bool {
    let mut g = PLAY.lock().unwrap();
    match g.as_mut() {
        Some(c) => matches!(c.try_wait(), Ok(None)),
        None => false,
    }
}

#[tauri::command]
pub fn stop_audio() {
    if let Some(mut c) = PLAY.lock().unwrap().take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

#[tauri::command]
pub async fn espeak_wav(text: String, lang: String, speed: Option<u32>) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = tmp("espeak.wav");
        let voice = if lang.starts_with("de") { "de" } else { "en-us" };
        let st = Command::new("espeak-ng")
            .args(["-v", voice, "-s", &speed.unwrap_or(165).to_string(), "-w", &path, &text])
            .status()
            .map_err(|e| format!("espeak-ng: {e}"))?;
        if !st.success() {
            return Err("espeak-ng failed".into());
        }
        std::fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
