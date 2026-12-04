//! PC access for the assistant: files anywhere (writes only inside $HOME), screenshots,
//! and a virtual mouse + keyboard (uinput) to control the desktop.
//! Every call is gated by the user's permission mode in the frontend.

use evdev::uinput::VirtualDevice;
use evdev::{AttributeSet, EventType, InputEvent, KeyCode, RelativeAxisCode};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

fn resolve(p: &str) -> PathBuf {
    let e = crate::models::expand(p);
    let pb = PathBuf::from(&e);
    if pb.is_absolute() {
        pb
    } else {
        home().join(pb)
    }
}

#[derive(Serialize)]
pub struct PcEntry {
    name: String,
    path: String,
    dir: bool,
    size: u64,
}

#[tauri::command]
pub fn pc_list(path: String) -> Result<Vec<PcEntry>, String> {
    let p = resolve(&path);
    let mut out: Vec<PcEntry> = std::fs::read_dir(&p)
        .map_err(|e| format!("{}: {e}", p.display()))?
        .flatten()
        .filter_map(|e| {
            let md = e.metadata().ok()?;
            Some(PcEntry { name: e.file_name().to_string_lossy().into(), path: e.path().to_string_lossy().into(), dir: md.is_dir(), size: md.len() })
        })
        .collect();
    out.sort_by(|a, b| b.dir.cmp(&a.dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

#[tauri::command]
pub fn pc_read(path: String, max_bytes: Option<usize>) -> Result<String, String> {
    let p = resolve(&path);
    let data = std::fs::read(&p).map_err(|e| format!("{}: {e}", p.display()))?;
    if data.iter().take(8000).any(|&b| b == 0) {
        return Err("binary file".into());
    }
    let max = max_bytes.unwrap_or(400_000);
    let s = String::from_utf8_lossy(&data[..data.len().min(max)]).into_owned();
    Ok(if data.len() > max { format!("{s}\n…(truncated, {} bytes total)", data.len()) } else { s })
}

#[tauri::command]
pub fn pc_read_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    let p = resolve(&path);
    let md = std::fs::metadata(&p).map_err(|e| format!("{}: {e}", p.display()))?;
    if md.len() > 30_000_000 {
        return Err("file too large".into());
    }
    std::fs::read(&p).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

/// Writes are limited to the home folder (no system files).
#[tauri::command]
pub fn pc_write(path: String, contents: String) -> Result<String, String> {
    let p = resolve(&path);
    let h = home();
    let parent = p.parent().ok_or("bad path")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let canon_parent = parent.canonicalize().map_err(|e| e.to_string())?;
    if !canon_parent.starts_with(&h) {
        return Err(format!("writing is only allowed inside {}", h.display()));
    }
    std::fs::write(&p, contents).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into())
}

#[tauri::command]
pub async fn pc_screenshot() -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let dir = crate::engine::data_dir().join("tmp");
        let _ = std::fs::create_dir_all(&dir);
        let f = dir.join("screen.png");
        let _ = std::fs::remove_file(&f);
        let st = Command::new("spectacle")
            .args(["-b", "-n", "-f", "-o"])
            .arg(&f)
            .status()
            .map_err(|e| format!("spectacle: {e}"))?;
        if !st.success() || !f.exists() {
            return Err("screenshot failed".into());
        }
        std::fs::read(&f).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/* ---------------- screen size ---------------- */

#[derive(Serialize, Clone, Copy)]
pub struct Screen {
    w: i32,
    h: i32,
}

fn screen() -> Screen {
    let out = Command::new("kscreen-doctor").arg("-j").output().ok();
    let mut w = 1920;
    let mut h = 1080;
    if let Some(o) = out {
        if let Ok(j) = serde_json::from_slice::<serde_json::Value>(&o.stdout) {
            let (mut maxx, mut maxy) = (0i64, 0i64);
            for op in j["outputs"].as_array().cloned().unwrap_or_default() {
                if !op["enabled"].as_bool().unwrap_or(false) {
                    continue;
                }
                let x = op["pos"]["x"].as_i64().unwrap_or(0);
                let y = op["pos"]["y"].as_i64().unwrap_or(0);
                let scale = op["scale"].as_f64().unwrap_or(1.0);
                let (mut sw, mut sh) = (op["size"]["width"].as_i64().unwrap_or(0), op["size"]["height"].as_i64().unwrap_or(0));
                let rot = op["rotation"].as_i64().unwrap_or(1);
                if rot == 2 || rot == 8 {
                    std::mem::swap(&mut sw, &mut sh);
                }
                maxx = maxx.max(x + (sw as f64 / scale) as i64);
                maxy = maxy.max(y + (sh as f64 / scale) as i64);
            }
            if maxx > 0 && maxy > 0 {
                w = maxx as i32;
                h = maxy as i32;
            }
        }
    }
    Screen { w, h }
}

#[tauri::command]
pub fn pc_screen() -> Screen {
    screen()
}

/* ---------------- virtual input ---------------- */

struct Devices {
    mouse: VirtualDevice,
    kbd: VirtualDevice,
    scr: Screen,
}

static DEV: Mutex<Option<Devices>> = Mutex::new(None);

fn ev(t: EventType, code: u16, v: i32) -> InputEvent {
    InputEvent::new(t.0, code, v)
}

fn create() -> Result<Devices, String> {
    let scr = screen();
    let e = |e: std::io::Error| format!("virtual input: {e} (is /dev/uinput writable?)");
    // Mouse = buttons + wheel at the current pointer position
    let mut mk = AttributeSet::<KeyCode>::new();
    for k in [KeyCode::BTN_LEFT, KeyCode::BTN_RIGHT, KeyCode::BTN_MIDDLE] {
        mk.insert(k);
    }
    let mut rel = AttributeSet::<RelativeAxisCode>::new();
    for r in [RelativeAxisCode::REL_X, RelativeAxisCode::REL_Y, RelativeAxisCode::REL_WHEEL, RelativeAxisCode::REL_HWHEEL] {
        rel.insert(r);
    }
    let mouse = VirtualDevice::builder().map_err(e)?.name("NiceAI mouse").with_keys(&mk).map_err(e)?.with_relative_axes(&rel).map_err(e)?.build().map_err(e)?;
    // KWin: make our virtual mouse move 1:1 (flat profile, no acceleration) so we can position it exactly
    std::thread::sleep(Duration::from_millis(700));
    let q = |args: &[&str]| -> String {
        Command::new("qdbus6").args(args).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
    };
    for d in q(&["org.kde.KWin", "/org/kde/KWin/InputDevice", "org.kde.KWin.InputDeviceManager.devicesSysNames"]).split_whitespace() {
        let path = format!("/org/kde/KWin/InputDevice/{d}");
        if q(&["org.kde.KWin", &path, "org.freedesktop.DBus.Properties.Get", "org.kde.KWin.InputDevice", "name"]) == "NiceAI mouse" {
            q(&["org.kde.KWin", &path, "org.freedesktop.DBus.Properties.Set", "org.kde.KWin.InputDevice", "pointerAccelerationProfileFlat", "true"]);
            q(&["org.kde.KWin", &path, "org.freedesktop.DBus.Properties.Set", "org.kde.KWin.InputDevice", "pointerAcceleration", "0"]);
        }
    }
    // Keyboard
    let mut kk = AttributeSet::<KeyCode>::new();
    for c in 1u16..=248 {
        kk.insert(KeyCode::new(c));
    }
    let kbd = VirtualDevice::builder().map_err(e)?.name("NiceAI keyboard").with_keys(&kk).map_err(e)?.build().map_err(e)?;
    // give the compositor a moment to pick the new devices up
    std::thread::sleep(Duration::from_millis(300));
    Ok(Devices { mouse, kbd, scr })
}

fn with_dev<T>(f: impl FnOnce(&mut Devices) -> Result<T, String>) -> Result<T, String> {
    let mut g = DEV.lock().unwrap();
    if g.is_none() {
        *g = Some(create()?);
    }
    f(g.as_mut().unwrap())
}

const SYN: EventType = EventType::SYNCHRONIZATION;
const KEY: EventType = EventType::KEY;
const REL: EventType = EventType::RELATIVE;

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

fn move_to(d: &mut Devices, x: i32, y: i32) -> Result<(), String> {
    // measured on KWin: after the corner reset the cursor lands 1 px further than requested
    let x = (x.clamp(0, d.scr.w - 1) - 1).max(0);
    let y = (y.clamp(0, d.scr.h - 1) - 1).max(0);
    let io = |e: std::io::Error| e.to_string();
    for _ in 0..8 {
        d.mouse.emit(&[ev(REL, RelativeAxisCode::REL_X.0, -1000), ev(REL, RelativeAxisCode::REL_Y.0, -1000), ev(SYN, 0, 0)]).map_err(io)?;
        sleep(5);
    }
    sleep(30);
    let (mut cx, mut cy) = (0, 0);
    while cx < x || cy < y {
        let dx = (x - cx).min(100);
        let dy = (y - cy).min(100);
        d.mouse.emit(&[ev(REL, RelativeAxisCode::REL_X.0, dx), ev(REL, RelativeAxisCode::REL_Y.0, dy), ev(SYN, 0, 0)]).map_err(io)?;
        cx += dx;
        cy += dy;
        sleep(4);
    }
    sleep(60);
    Ok(())
}

fn button(d: &mut Devices, b: KeyCode, double: bool) -> Result<(), String> {
    let io = |e: std::io::Error| e.to_string();
    for i in 0..(if double { 2 } else { 1 }) {
        if i > 0 {
            sleep(90);
        }
        d.mouse.emit(&[ev(KEY, b.0, 1), ev(SYN, 0, 0)]).map_err(io)?;
        sleep(40);
        d.mouse.emit(&[ev(KEY, b.0, 0), ev(SYN, 0, 0)]).map_err(io)?;
    }
    Ok(())
}

/// Logical key name → evdev keycode, for the German (de) layout.
fn keycode(name: &str) -> Option<KeyCode> {
    let n = name.trim().to_lowercase();
    let k = match n.as_str() {
        "ctrl" | "control" | "strg" => KeyCode::KEY_LEFTCTRL,
        "shift" => KeyCode::KEY_LEFTSHIFT,
        "alt" => KeyCode::KEY_LEFTALT,
        "altgr" => KeyCode::KEY_RIGHTALT,
        "super" | "meta" | "win" | "windows" => KeyCode::KEY_LEFTMETA,
        "enter" | "return" => KeyCode::KEY_ENTER,
        "esc" | "escape" => KeyCode::KEY_ESC,
        "tab" => KeyCode::KEY_TAB,
        "space" => KeyCode::KEY_SPACE,
        "backspace" => KeyCode::KEY_BACKSPACE,
        "delete" | "del" | "entf" => KeyCode::KEY_DELETE,
        "insert" => KeyCode::KEY_INSERT,
        "home" | "pos1" => KeyCode::KEY_HOME,
        "end" => KeyCode::KEY_END,
        "pageup" => KeyCode::KEY_PAGEUP,
        "pagedown" => KeyCode::KEY_PAGEDOWN,
        "up" => KeyCode::KEY_UP,
        "down" => KeyCode::KEY_DOWN,
        "left" => KeyCode::KEY_LEFT,
        "right" => KeyCode::KEY_RIGHT,
        "print" | "printscreen" => KeyCode::KEY_SYSRQ,
        "volumeup" => KeyCode::KEY_VOLUMEUP,
        "volumedown" => KeyCode::KEY_VOLUMEDOWN,
        "mute" => KeyCode::KEY_MUTE,
        "playpause" => KeyCode::KEY_PLAYPAUSE,
        "next" => KeyCode::KEY_NEXTSONG,
        "previous" | "prev" => KeyCode::KEY_PREVIOUSSONG,
        // de layout: y and z are swapped
        "y" => KeyCode::KEY_Z,
        "z" => KeyCode::KEY_Y,
        _ => {
            if let Some(f) = n.strip_prefix('f').and_then(|x| x.parse::<u16>().ok()) {
                return match f {
                    1..=10 => Some(KeyCode::new(KeyCode::KEY_F1.0 + f - 1)),
                    11 => Some(KeyCode::KEY_F11),
                    12 => Some(KeyCode::KEY_F12),
                    _ => None,
                };
            }
            if n.chars().count() == 1 {
                let c = n.chars().next().unwrap();
                const LETTERS: &[(char, KeyCode)] = &[
                    ('a', KeyCode::KEY_A), ('b', KeyCode::KEY_B), ('c', KeyCode::KEY_C), ('d', KeyCode::KEY_D), ('e', KeyCode::KEY_E),
                    ('f', KeyCode::KEY_F), ('g', KeyCode::KEY_G), ('h', KeyCode::KEY_H), ('i', KeyCode::KEY_I), ('j', KeyCode::KEY_J),
                    ('k', KeyCode::KEY_K), ('l', KeyCode::KEY_L), ('m', KeyCode::KEY_M), ('n', KeyCode::KEY_N), ('o', KeyCode::KEY_O),
                    ('p', KeyCode::KEY_P), ('q', KeyCode::KEY_Q), ('r', KeyCode::KEY_R), ('s', KeyCode::KEY_S), ('t', KeyCode::KEY_T),
                    ('u', KeyCode::KEY_U), ('v', KeyCode::KEY_V), ('w', KeyCode::KEY_W), ('x', KeyCode::KEY_X),
                    ('1', KeyCode::KEY_1), ('2', KeyCode::KEY_2), ('3', KeyCode::KEY_3), ('4', KeyCode::KEY_4), ('5', KeyCode::KEY_5),
                    ('6', KeyCode::KEY_6), ('7', KeyCode::KEY_7), ('8', KeyCode::KEY_8), ('9', KeyCode::KEY_9), ('0', KeyCode::KEY_0),
                ];
                return LETTERS.iter().find(|(ch, _)| *ch == c).map(|(_, k)| *k);
            }
            return None;
        }
    };
    Some(k)
}

fn press_combo(d: &mut Devices, combo: &str) -> Result<(), String> {
    let keys: Vec<KeyCode> = combo
        .split('+')
        .map(|k| keycode(k).ok_or_else(|| format!("unknown key '{k}'")))
        .collect::<Result<_, _>>()?;
    let io = |e: std::io::Error| e.to_string();
    for k in &keys {
        d.kbd.emit(&[ev(KEY, k.0, 1), ev(SYN, 0, 0)]).map_err(io)?;
        sleep(25);
    }
    for k in keys.iter().rev() {
        d.kbd.emit(&[ev(KEY, k.0, 0), ev(SYN, 0, 0)]).map_err(io)?;
        sleep(15);
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct InputAction {
    action: String, // move | click | double_click | right_click | middle_click | scroll | key | type
    x: Option<i32>,
    y: Option<i32>,
    amount: Option<i32>,
    keys: Option<String>,
    text: Option<String>,
    terminal: Option<bool>,
}

#[tauri::command]
pub async fn pc_input(a: InputAction) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_dev(|d| {
            if let (Some(x), Some(y)) = (a.x, a.y) {
                if a.action != "key" && a.action != "type" {
                    move_to(d, x, y)?;
                }
            }
            match a.action.as_str() {
                "move" => {}
                "click" => button(d, KeyCode::BTN_LEFT, false)?,
                "double_click" => button(d, KeyCode::BTN_LEFT, true)?,
                "right_click" => button(d, KeyCode::BTN_RIGHT, false)?,
                "middle_click" => button(d, KeyCode::BTN_MIDDLE, false)?,
                "scroll" => {
                    let n = a.amount.unwrap_or(-3);
                    for _ in 0..n.unsigned_abs() {
                        d.mouse.emit(&[ev(REL, RelativeAxisCode::REL_WHEEL.0, n.signum()), ev(SYN, 0, 0)]).map_err(|e| e.to_string())?;
                        sleep(30);
                    }
                }
                "key" => press_combo(d, a.keys.as_deref().ok_or("keys missing")?)?,
                "type" => {
                    // paste via clipboard: works for every language/layout. Old clipboard is restored afterwards.
                    let text = a.text.clone().ok_or("text missing")?;
                    let old = Command::new("wl-paste").arg("-n").output().ok().filter(|o| o.status.success()).map(|o| o.stdout);
                    let mut child = Command::new("wl-copy").stdin(std::process::Stdio::piped()).spawn().map_err(|e| format!("wl-copy: {e}"))?;
                    use std::io::Write;
                    child.stdin.take().unwrap().write_all(text.as_bytes()).map_err(|e| e.to_string())?;
                    let _ = child.wait();
                    sleep(120);
                    press_combo(d, if a.terminal.unwrap_or(false) { "ctrl+shift+v" } else { "ctrl+v" })?;
                    sleep(250);
                    if let Some(old) = old {
                        if let Ok(mut c) = Command::new("wl-copy").stdin(std::process::Stdio::piped()).spawn() {
                            let _ = c.stdin.take().unwrap().write_all(&old);
                            let _ = c.wait();
                        }
                    }
                }
                other => return Err(format!("unknown action {other}")),
            }
            Ok(format!("{} done", a.action))
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
