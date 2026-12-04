//! Downloads with resume + progress, HTTP helpers, web search and page fetching.

use futures_util::StreamExt;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter, State};
use tokio::io::AsyncWriteExt;

const UA: &str = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0 Safari/537.36";

fn client() -> reqwest::Client {
    reqwest::Client::builder().user_agent(UA).timeout(std::time::Duration::from_secs(30)).build().unwrap()
}

#[derive(Default, Clone)]
pub struct Downloads(pub Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    id: String,
    received: u64,
    total: u64,
    speed: f64,
    done: bool,
    error: Option<String>,
    cancelled: bool,
    path: String,
}

#[tauri::command]
pub async fn download_start(app: AppHandle, downloads: State<'_, Downloads>, id: String, url: String, dest: String) -> Result<(), String> {
    let dest = crate::models::expand(&dest);
    let flag = Arc::new(AtomicBool::new(false));
    downloads.0.lock().unwrap().insert(id.clone(), flag.clone());
    let map = downloads.0.clone();
    tauri::async_runtime::spawn(async move {
        let res = run_download(&app, &id, &url, &dest, flag.clone()).await;
        map.lock().unwrap().remove(&id);
        let cancelled = flag.load(Ordering::Relaxed);
        let ev = match res {
            Ok((r, t)) => Progress { id, received: r, total: t, speed: 0.0, done: !cancelled, error: None, cancelled, path: dest },
            Err(e) => Progress { id, received: 0, total: 0, speed: 0.0, done: false, error: Some(e), cancelled, path: dest },
        };
        let _ = app.emit("download-progress", ev);
    });
    Ok(())
}

async fn run_download(app: &AppHandle, id: &str, url: &str, dest: &str, cancel: Arc<AtomicBool>) -> Result<(u64, u64), String> {
    if let Some(parent) = std::path::Path::new(dest).parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
    }
    let part = format!("{dest}.part");
    let mut have = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
    let c = reqwest::Client::builder().user_agent(UA).connect_timeout(std::time::Duration::from_secs(20)).build().unwrap();
    let mut req = c.get(url);
    if have > 0 {
        req = req.header("Range", format!("bytes={have}-"));
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("HTTP {status}"));
    }
    if have > 0 && status.as_u16() != 206 {
        have = 0; // server ignored range: restart
    }
    let total = resp.content_length().map(|l| l + have).unwrap_or(0);
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(have > 0)
        .truncate(have == 0)
        .open(&part)
        .await
        .map_err(|e| e.to_string())?;
    let mut stream = resp.bytes_stream();
    let mut received = have;
    let mut last = Instant::now();
    let mut last_bytes = received;
    while let Some(chunk) = stream.next().await {
        if cancel.load(Ordering::Relaxed) {
            file.flush().await.ok();
            return Ok((received, total));
        }
        let chunk = chunk.map_err(|e| e.to_string())?;
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        let el = last.elapsed().as_secs_f64();
        if el >= 0.5 {
            let speed = (received - last_bytes) as f64 / el;
            last = Instant::now();
            last_bytes = received;
            let _ = app.emit(
                "download-progress",
                Progress { id: id.into(), received, total, speed, done: false, error: None, cancelled: false, path: dest.into() },
            );
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    tokio::fs::rename(&part, dest).await.map_err(|e| e.to_string())?;
    Ok((received, total))
}

#[tauri::command]
pub fn download_cancel(downloads: State<Downloads>, id: String) -> bool {
    if let Some(f) = downloads.0.lock().unwrap().get(&id) {
        f.store(true, Ordering::Relaxed);
        true
    } else {
        false
    }
}

#[tauri::command]
pub async fn http_get_text(url: String) -> Result<String, String> {
    let r = client().get(&url).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status()));
    }
    r.text().await.map_err(|e| e.to_string())
}

#[derive(Serialize)]
pub struct SearchResult {
    title: String,
    url: String,
    snippet: String,
}

#[tauri::command]
pub async fn web_search(query: String, max: Option<usize>) -> Result<Vec<SearchResult>, String> {
    let max = max.unwrap_or(6);
    let body = client()
        .post("https://html.duckduckgo.com/html/")
        .form(&[("q", query.as_str()), ("kl", "wt-wt")])
        .send()
        .await
        .map_err(|e| e.to_string())?
        .text()
        .await
        .map_err(|e| e.to_string())?;
    let doc = scraper::Html::parse_document(&body);
    let res_sel = scraper::Selector::parse(".result").unwrap();
    let a_sel = scraper::Selector::parse("a.result__a").unwrap();
    let s_sel = scraper::Selector::parse(".result__snippet").unwrap();
    let mut out = vec![];
    for r in doc.select(&res_sel) {
        if r.value().attr("class").map(|c| c.contains("result--ad")).unwrap_or(false) {
            continue;
        }
        let Some(a) = r.select(&a_sel).next() else { continue };
        let mut href = a.value().attr("href").unwrap_or("").to_string();
        if let Some(pos) = href.find("uddg=") {
            let enc = href[pos + 5..].split('&').next().unwrap_or("");
            href = urlencoding::decode(enc).map(|s| s.into_owned()).unwrap_or(href);
        }
        if href.starts_with("//") {
            href = format!("https:{href}");
        }
        let title = a.text().collect::<String>().trim().to_string();
        let snippet = r.select(&s_sel).next().map(|s| s.text().collect::<String>().trim().to_string()).unwrap_or_default();
        if !href.is_empty() && !title.is_empty() {
            out.push(SearchResult { title, url: href, snippet });
        }
        if out.len() >= max {
            break;
        }
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct Page {
    title: String,
    text: String,
    url: String,
}

#[tauri::command]
pub async fn fetch_page(url: String, max_chars: Option<usize>) -> Result<Page, String> {
    let max_chars = max_chars.unwrap_or(12000);
    let r = client().get(&url).send().await.map_err(|e| e.to_string())?;
    let final_url = r.url().to_string();
    let ct = r.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let body = r.text().await.map_err(|e| e.to_string())?;
    if !ct.contains("html") {
        return Ok(Page { title: final_url.clone(), text: body.chars().take(max_chars).collect(), url: final_url });
    }
    let doc = scraper::Html::parse_document(&body);
    let title = scraper::Selector::parse("title")
        .ok()
        .and_then(|s| doc.select(&s).next().map(|t| t.text().collect::<String>().trim().to_string()))
        .unwrap_or_default();
    let root_sel = ["article", "main", "[role=main]", "body"];
    let block = scraper::Selector::parse("h1,h2,h3,h4,p,li,pre,td,blockquote").unwrap();
    let mut text = String::new();
    for rs in root_sel {
        let sel = scraper::Selector::parse(rs).unwrap();
        if let Some(root) = doc.select(&sel).next() {
            for el in root.select(&block) {
                let t: String = el.text().collect::<Vec<_>>().join(" ");
                let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
                if t.len() > 1 {
                    let name = el.value().name();
                    if name.starts_with('h') && name.len() == 2 {
                        text.push_str("\n## ");
                    } else if name == "li" {
                        text.push_str("- ");
                    }
                    text.push_str(&t);
                    text.push('\n');
                }
                if text.len() > max_chars * 2 {
                    break;
                }
            }
            if text.len() > 400 {
                break;
            }
        }
    }
    Ok(Page { title, text: text.chars().take(max_chars).collect(), url: final_url })
}
