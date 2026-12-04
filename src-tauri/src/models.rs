//! Finds local GGUF models and reads their metadata header.

use serde::Serialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

#[derive(Serialize, Default, Clone)]
pub struct GgufMeta {
    arch: String,
    name: String,
    block_count: u64,
    context_length: u64,
    embedding_length: u64,
    head_count: u64,
    head_count_kv: u64,
    key_length: u64,
    value_length: u64,
    full_attention_interval: u64,
    expert_count: u64,
    nextn_layers: u64,
    file_type: u64,
    size_label: String,
    has_chat_template: bool,
    pooling: bool,
}

#[derive(Serialize)]
pub struct LocalModel {
    path: String,
    file: String,
    dir: String,
    size: u64,
    modified: u64,
    kind: String, // "llm" | "mmproj" | "mtp" | "embed" | "asr" | "tts"
    mmproj: Option<String>,
    /// separate multi-token-prediction draft head (e.g. Qwen4 "mtp-*.gguf")
    mtp: Option<String>,
    meta: Option<GgufMeta>,
}

enum Val {
    U(u64),
    S(String),
    B(bool),
    Other,
}

struct R<T: Read + Seek> {
    r: T,
}

impl<T: Read + Seek> R<T> {
    fn u32(&mut self) -> std::io::Result<u32> {
        let mut b = [0u8; 4];
        self.r.read_exact(&mut b)?;
        Ok(u32::from_le_bytes(b))
    }
    fn u64(&mut self) -> std::io::Result<u64> {
        let mut b = [0u8; 8];
        self.r.read_exact(&mut b)?;
        Ok(u64::from_le_bytes(b))
    }
    fn skip(&mut self, n: i64) -> std::io::Result<()> {
        self.r.seek(SeekFrom::Current(n))?;
        Ok(())
    }
    fn string(&mut self) -> std::io::Result<String> {
        let len = self.u64()?;
        if len > 1 << 20 {
            self.skip(len as i64)?;
            return Ok(String::new());
        }
        let mut b = vec![0u8; len as usize];
        self.r.read_exact(&mut b)?;
        Ok(String::from_utf8_lossy(&b).into_owned())
    }
    fn scalar_size(t: u32) -> Option<i64> {
        Some(match t {
            0 | 1 | 7 => 1,
            2 | 3 => 2,
            4 | 5 | 6 => 4,
            10 | 11 | 12 => 8,
            _ => return None,
        })
    }
    fn value(&mut self, t: u32) -> std::io::Result<Val> {
        Ok(match t {
            0 | 1 => {
                let mut b = [0u8; 1];
                self.r.read_exact(&mut b)?;
                Val::U(b[0] as u64)
            }
            2 | 3 => {
                let mut b = [0u8; 2];
                self.r.read_exact(&mut b)?;
                Val::U(u16::from_le_bytes(b) as u64)
            }
            4 | 5 => Val::U(self.u32()? as u64),
            6 => {
                self.u32()?;
                Val::Other
            }
            7 => {
                let mut b = [0u8; 1];
                self.r.read_exact(&mut b)?;
                Val::B(b[0] != 0)
            }
            8 => Val::S(self.string()?),
            9 => {
                let et = self.u32()?;
                let n = self.u64()?;
                if let Some(sz) = Self::scalar_size(et) {
                    self.skip(sz * n as i64)?;
                } else if et == 8 {
                    for _ in 0..n {
                        let l = self.u64()?;
                        self.skip(l as i64)?;
                    }
                } else {
                    for _ in 0..n {
                        self.value(et)?;
                    }
                }
                Val::Other
            }
            10 | 11 => Val::U(self.u64()?),
            12 => {
                self.u64()?;
                Val::Other
            }
            _ => return Err(std::io::Error::other("bad gguf type")),
        })
    }
}

pub fn read_meta(path: &Path) -> Option<(GgufMeta, HashMap<String, String>)> {
    let f = File::open(path).ok()?;
    let mut r = R { r: BufReader::with_capacity(1 << 16, f) };
    let mut magic = [0u8; 4];
    r.r.read_exact(&mut magic).ok()?;
    if &magic != b"GGUF" {
        return None;
    }
    let _ver = r.u32().ok()?;
    let _tensors = r.u64().ok()?;
    let kv = r.u64().ok()?;
    let mut raw: HashMap<String, String> = HashMap::new();
    let mut m = GgufMeta::default();
    let mut nums: HashMap<String, u64> = HashMap::new();
    for _ in 0..kv.min(100_000) {
        let key = r.string().ok()?;
        let t = r.u32().ok()?;
        let v = r.value(t).ok()?;
        match v {
            Val::U(n) => {
                nums.insert(key.clone(), n);
            }
            Val::S(s) => {
                if key == "tokenizer.chat_template" {
                    m.has_chat_template = true;
                } else {
                    raw.insert(key.clone(), s);
                }
            }
            Val::B(b) => {
                raw.insert(key.clone(), b.to_string());
            }
            Val::Other => {}
        }
    }
    m.arch = raw.get("general.architecture").cloned().unwrap_or_default();
    m.name = raw.get("general.name").cloned().unwrap_or_default();
    m.size_label = raw.get("general.size_label").cloned().unwrap_or_default();
    let a = m.arch.clone();
    let g = |k: &str| nums.get(&format!("{a}.{k}")).copied().unwrap_or(0);
    m.block_count = g("block_count");
    m.context_length = g("context_length");
    m.embedding_length = g("embedding_length");
    m.head_count = g("attention.head_count");
    m.head_count_kv = g("attention.head_count_kv");
    m.key_length = g("attention.key_length");
    m.value_length = g("attention.value_length");
    m.full_attention_interval = g("full_attention_interval");
    m.expert_count = g("expert_count");
    m.nextn_layers = g("nextn_predict_layers");
    m.pooling = nums.contains_key(&format!("{a}.pooling_type"));
    m.file_type = nums.get("general.file_type").copied().unwrap_or(0);
    Some((m, raw))
}

fn classify(file: &str, meta: &Option<GgufMeta>) -> String {
    let l = file.to_lowercase();
    if l.contains("mmproj") {
        return "mmproj".into();
    }
    if l.starts_with("mtp-") {
        return "mtp".into();
    }
    if l.contains("asr") || l.contains("whisper") {
        return "asr".into();
    }
    if l.contains("tts") {
        return "tts".into();
    }
    if l.contains("embed") || meta.as_ref().map(|m| m.pooling && !m.has_chat_template).unwrap_or(false) {
        return "embed".into();
    }
    "llm".into()
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 {
        return;
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            // image/video models live in models/create and are not chat models
            if p.file_name().map(|n| n == "create").unwrap_or(false) {
                continue;
            }
            walk(&p, depth + 1, out);
        } else if p.extension().map(|x| x == "gguf").unwrap_or(false) {
            out.push(p);
        }
    }
}

#[tauri::command]
pub async fn scan_models(dirs: Vec<String>) -> Vec<LocalModel> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut files = vec![];
        for d in &dirs {
            walk(Path::new(&expand(d)), 0, &mut files);
        }
        files.sort();
        files.dedup();
        let mut out = vec![];
        for p in &files {
            let file = p.file_name().unwrap().to_string_lossy().to_string();
            // skip non-first shards of split models
            if file.contains("-of-") && !file.contains("-00001-of-") {
                continue;
            }
            let md = std::fs::metadata(p).ok();
            let mut size = md.as_ref().map(|m| m.len()).unwrap_or(0);
            if file.contains("-00001-of-") {
                let prefix = file.split("-00001-of-").next().unwrap_or("").to_string();
                size = files
                    .iter()
                    .filter(|q| q.parent() == p.parent() && q.file_name().unwrap().to_string_lossy().starts_with(&prefix))
                    .filter_map(|q| std::fs::metadata(q).ok().map(|m| m.len()))
                    .sum();
            }
            let modified = md
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let meta = read_meta(p).map(|x| x.0);
            let kind = classify(&file, &meta);
            let dir = p.parent().unwrap().to_path_buf();
            let mmproj = if kind == "llm" || kind == "asr" || kind == "tts" {
                let lower_model = file.to_lowercase();
                let mut cands: Vec<&PathBuf> = files
                    .iter()
                    .filter(|q| q.parent() == Some(dir.as_path()) && q.file_name().unwrap().to_string_lossy().to_lowercase().contains("mmproj"))
                    .collect();
                // prefer a projector whose name shares a token with the model
                cands.sort_by_key(|q| {
                    let n = q.file_name().unwrap().to_string_lossy().to_lowercase();
                    let shared = lower_model.split(['-', '.', '_']).filter(|t| t.len() > 3 && n.contains(t)).count();
                    std::cmp::Reverse(shared)
                });
                cands.first().map(|q| q.to_string_lossy().to_string())
            } else {
                None
            };
            let mtp = if kind == "llm" {
                let lower_model = file.to_lowercase();
                let mut cands: Vec<&PathBuf> = files
                    .iter()
                    .filter(|q| q.parent() == Some(dir.as_path()) && q.file_name().unwrap().to_string_lossy().to_lowercase().starts_with("mtp-"))
                    .collect();
                cands.sort_by_key(|q| {
                    let n = q.file_name().unwrap().to_string_lossy().to_lowercase();
                    let shared = lower_model.split(['-', '.', '_']).filter(|t| t.len() > 3 && n.contains(t)).count();
                    std::cmp::Reverse(shared)
                });
                cands.first().map(|q| q.to_string_lossy().to_string())
            } else {
                None
            };
            out.push(LocalModel {
                path: p.to_string_lossy().into(),
                file,
                dir: dir.to_string_lossy().into(),
                size,
                modified,
                kind,
                mmproj,
                mtp,
                meta,
            });
        }
        out
    })
    .await
    .unwrap_or_default()
}

pub fn expand(p: &str) -> String {
    if let Some(rest) = p.strip_prefix("~") {
        format!("{}{}", std::env::var("HOME").unwrap_or_default(), rest)
    } else {
        p.to_string()
    }
}

#[tauri::command]
pub fn delete_model(path: String) -> Result<(), String> {
    let p = PathBuf::from(expand(&path));
    if p.extension().map(|x| x != "gguf").unwrap_or(true) {
        return Err("Only .gguf files can be deleted".into());
    }
    std::fs::remove_file(&p).map_err(|e| e.to_string())
}
