mod audio;
mod browser;
mod code;
mod create;
mod engine;
mod models;
mod net;
mod pc;
mod procs;
mod sys;
mod update;

use tauri::Manager;

#[tauri::command]
fn home_dir() -> String {
    std::env::var("HOME").unwrap_or_default()
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    let p = models::expand(&path);
    if let Some(parent) = std::path::Path::new(&p).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(p, contents).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_binary_file(path: String, data: Vec<u8>) -> Result<(), String> {
    let p = models::expand(&path);
    if let Some(parent) = std::path::Path::new(&p).parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(p, data).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    std::fs::read_to_string(models::expand(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
fn read_binary_file(path: String) -> Result<tauri::ipc::Response, String> {
    std::fs::read(models::expand(&path)).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    std::path::Path::new(&models::expand(&path)).exists()
}

#[tauri::command]
fn disk_free(path: String) -> u64 {
    let p = std::ffi::CString::new(models::expand(&path)).unwrap_or_default();
    unsafe {
        let mut s: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(p.as_ptr(), &mut s) == 0 {
            (s.f_bavail as u64) * (s.f_frsize as u64)
        } else {
            0
        }
    }
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(models::expand(&path))
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn clipboard_write(text: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        let candidates: Vec<(&str, &[&str])> = if is_wayland {
            vec![
                ("wl-copy", &[]),
                ("xclip", &["-selection", "clipboard"]),
                ("xsel", &["--clipboard", "--input"]),
            ]
        } else {
            vec![
                ("xclip", &["-selection", "clipboard"]),
                ("xsel", &["--clipboard", "--input"]),
                ("wl-copy", &[]),
            ]
        };
        let mut last_err = String::from("no clipboard tool found (install wl-clipboard or xclip)");
        for (prog, args) in candidates {
            match Command::new(prog)
                .args(args)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
            {
                Ok(mut child) => {
                    if let Some(mut stdin) = child.stdin.take() {
                        let _ = stdin.write_all(text.as_bytes());
                    }
                    match child.wait() {
                        Ok(st) if st.success() => return Ok(()),
                        Ok(st) => last_err = format!("{prog} exited with {st}"),
                        Err(e) => last_err = format!("{prog}: {e}"),
                    }
                }
                Err(e) => last_err = format!("{prog}: {e}"),
            }
        }
        Err(last_err)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn clipboard_read() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use std::process::Command;
        let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        let candidates: Vec<(&str, &[&str])> = if is_wayland {
            vec![
                ("wl-paste", &["--no-newline"]),
                ("xclip", &["-o", "-selection", "clipboard"]),
                ("xsel", &["--clipboard", "--output"]),
            ]
        } else {
            vec![
                ("xclip", &["-o", "-selection", "clipboard"]),
                ("xsel", &["--clipboard", "--output"]),
                ("wl-paste", &["--no-newline"]),
            ]
        };
        let mut last_err = String::from("no clipboard tool found (install wl-clipboard or xclip)");
        for (prog, args) in candidates {
            match Command::new(prog).args(args).output() {
                Ok(out) => {
                    if out.status.success() {
                        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
                    }
                    let err = String::from_utf8_lossy(&out.stderr).to_lowercase();
                    if err.contains("nothing is copied") || err.contains("empty") || err.contains("no selection") || err.contains("target string not available") {
                        return Ok(String::new());
                    }
                    last_err = format!("{prog}: {}", String::from_utf8_lossy(&out.stderr).trim());
                }
                Err(e) => last_err = format!("{prog}: {e}"),
            }
        }
        Err(last_err)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // GPU rendering stays ON (the DMA-BUF renderer). Forcing it off made WebKit draw on the CPU (~2 fps).
    // Safe mode for broken drivers: start with NICEAI_SAFE_RENDER=1 (desktop action "Safe mode").
    if std::env::var_os("NICEAI_SAFE_RENDER").is_some() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    let engines = engine::Engines::default();
    let engines_exit = engines.clone();
    let terms = code::Terms::default();
    let terms_exit = terms.clone();
    let procs = procs::Procs::default();
    let procs_exit = procs.clone();
    let browsers = browser::Browsers::default();
    let browsers_exit = browsers.clone();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(engines)
        .manage(net::Downloads::default())
        .manage(terms)
        .manage(procs)
        .manage(browsers)
        .invoke_handler(tauri::generate_handler![
            engine::engine_info,
            engine::engine_start,
            engine::engine_stop,
            engine::engine_list,
            sys::sys_stats,
            models::scan_models,
            models::delete_model,
            net::download_start,
            net::download_cancel,
            net::http_get_text,
            net::web_search,
            net::fetch_page,
            home_dir,
            write_text_file,
            write_binary_file,
            read_text_file,
            read_binary_file,
            path_exists,
            disk_free,
            open_path,
            clipboard_write,
            clipboard_read,
            audio::rec_start,
            audio::rec_stop,
            audio::rec_cancel,
            audio::play_audio,
            audio::audio_playing,
            audio::stop_audio,
            audio::espeak_wav,
            code::fs_list,
            code::project_tree,
            code::fs_read,
            code::fs_read_bytes,
            code::fs_write,
            code::fs_exists,
            code::fs_search,
            code::run_shell,
            code::run_program,
            code::term_open,
            code::term_write,
            code::term_resize,
            code::term_close,
            code::kde_theme,
            procs::proc_start,
            procs::proc_output,
            procs::proc_stop,
            procs::proc_list,
            browser::browser_cdp,
            browser::browser_logs,
            browser::browser_status,
            browser::browser_close,
            update::update_check,
            update::update_install,
            update::update_restart,
            pc::pc_list,
            pc::pc_read,
            pc::pc_read_bytes,
            pc::pc_write,
            pc::pc_screenshot,
            pc::pc_screen,
            pc::pc_input,
            create::sd_info,
            create::sd_start,
            create::sd_scan_models,
            create::sd_http,
            create::sd_save,
            create::file_data_url,
            create::delete_output,
        ])
        .setup(|app| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_title("NiceAI");
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building NiceAI")
        .run(move |_app, event| {
            if let tauri::RunEvent::Exit = event {
                engine::stop_all(&engines_exit);
                audio::rec_cancel();
                audio::stop_audio();
                code::close_all(&terms_exit);
                procs::stop_all(&procs_exit);
                browser::stop_all(&browsers_exit);
            }
        });
}
