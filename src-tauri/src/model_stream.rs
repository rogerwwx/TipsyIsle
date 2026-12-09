use base64::Engine;
use reqwest::{header::HeaderMap, Client, Url};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    sync::watch,
};

#[derive(Clone, Default)]
struct Progress {
    bytes: usize,
    end: Option<Result<(), String>>,
}
struct Transfer {
    path: PathBuf,
    progress: watch::Receiver<Progress>,
    cancel: watch::Sender<bool>,
    retain: std::sync::atomic::AtomicBool,
}
type Transfers = Mutex<HashMap<String, Arc<Transfer>>>;
static TRANSFERS: OnceLock<Transfers> = OnceLock::new();
fn transfers() -> &'static Transfers {
    TRANSFERS.get_or_init(Default::default)
}
const MAX_BYTES: usize = 32 * 1024 * 1024;

pub fn clean(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let dir = app.path().app_cache_dir()?.join("model-streams");
    std::fs::create_dir_all(&dir)?;
    for entry in std::fs::read_dir(dir)?.flatten() {
        if entry.file_type()?.is_file()
            && entry.path().extension().is_some_and(|ext| ext == "part")
            && entry.metadata()?.modified()?.elapsed().unwrap_or_default()
                > Duration::from_secs(86400)
        {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct Head {
    status: u16,
    mime: String,
}

#[tauri::command]
pub async fn tipsy_stream_start(
    app: AppHandle,
    id: String,
    url: String,
    method: String,
    follow: bool,
    retain: bool,
    headers: HashMap<String, String>,
    body: Option<String>,
    multipart: Option<String>,
) -> Result<Head, String> {
    if id.len() != 36 || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("无效请求标识".into());
    }
    let url = Url::parse(&url).map_err(|_| "无效模型地址")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("无效模型地址".into());
    }
    let headers = HeaderMap::try_from(&headers).map_err(|_| "模型请求头无效")?;
    let method = match method.as_str() {
        "GET" if body.is_none() && multipart.is_none() => reqwest::Method::GET,
        "POST" => reqwest::Method::POST,
        _ => return Err("不支持的模型请求方法".into()),
    };
    let body = match (body, multipart) {
        (None, Some(data)) if data.len() <= MAX_BYTES * 2 => Some(
            base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|_| "参考图请求格式错误")?,
        ),
        (body, None) => body.map(String::into_bytes),
        _ => return Err("参考图请求超过限制".into()),
    };
    let origin = url.origin();
    let redirects = reqwest::redirect::Policy::custom(move |attempt| {
        if follow && attempt.previous().len() < 5 && attempt.url().origin() == origin {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    let client = Client::builder()
        .retry(reqwest::retry::never())
        .redirect(redirects)
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(300))
        .tcp_keepalive(Duration::from_secs(45))
        .build()
        .map_err(|_| "无法创建模型连接")?;
    let path = app
        .path()
        .app_cache_dir()
        .map_err(|_| "无法打开本地缓冲")?
        .join("model-streams")
        .join(format!("{id}.part"));
    let (progress, rx) = watch::channel(Progress::default());
    let (cancel, mut stopped) = watch::channel(false);
    let transfer = Arc::new(Transfer {
        path: path.clone(),
        progress: rx,
        cancel,
        retain: retain.into(),
    });
    {
        let mut live = transfers().lock().unwrap();
        if live.len() >= 8 || live.contains_key(&id) {
            return Err("已有过多模型连接".into());
        }
        live.insert(id.clone(), transfer.clone());
    }
    let (send_head, head) = tokio::sync::oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let mut send_head = Some(send_head);
        let pump = async {
            let mut file = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&path)
                .await
                .map_err(|_| "无法创建本地回复缓冲")?;
            let request = client.request(method, url).headers(headers);
            let mut response = match body {
                Some(bytes) => request.body(bytes),
                None => request,
            }
            .send()
            .await
            .map_err(|_| "模型连接失败或超时")?;
            let mime = response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned();
            send_head
                .take()
                .unwrap()
                .send(Ok(Head {
                    status: response.status().as_u16(),
                    mime,
                }))
                .map_err(|_| "请求已取消")?;
            let mut bytes: usize = 0;
            while let Some(chunk) = response.chunk().await.map_err(|err| {
                if err.is_timeout() {
                    "模型回复长时间无数据"
                } else {
                    "模型响应体传输中断"
                }
            })? {
                bytes = bytes
                    .checked_add(chunk.len())
                    .filter(|n| *n <= MAX_BYTES)
                    .ok_or("回复超过本地缓冲上限")?;
                file.write_all(&chunk)
                    .await
                    .map_err(|_| "本地回复缓冲写入失败")?;
                file.flush().await.map_err(|_| "本地回复缓冲写入失败")?;
                progress.send_modify(|p| p.bytes = bytes);
            }
            Ok::<(), &str>(())
        };
        let result = tokio::select! { result=pump=>result, _=stopped.changed()=>Err("请求已取消"), _=tokio::time::sleep(Duration::from_secs(1800))=>Err("生成已达到单次运行时限") };
        if let Some(sender) = send_head.take() {
            let _ = sender.send(Err(result.err().unwrap_or("模型连接未建立").to_owned()));
        }
        progress.send_modify(|p| p.end = Some(result.map_err(str::to_owned)));
        if !*stopped.borrow() {
            tokio::select! {_=stopped.changed()=>(),_=tokio::time::sleep(Duration::from_secs(3600))=>()};
        }
        transfers().lock().unwrap().remove(&id);
        if !transfer.retain.load(std::sync::atomic::Ordering::SeqCst) {
            let _ = fs::remove_file(path).await;
        }
    });
    head.await
        .map_err(|_| "模型连接未建立或已中断".to_owned())?
}

#[tauri::command]
pub async fn tipsy_stream_read(id: String, offset: usize) -> Result<tauri::ipc::Response, String> {
    let transfer = transfers()
        .lock()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or("回复缓冲已过期")?;
    let mut progress = transfer.progress.clone();
    loop {
        let state = progress.borrow_and_update().clone();
        if offset > state.bytes {
            return Err("无效读取位置".into());
        }
        if offset < state.bytes {
            let mut buf = vec![0; (state.bytes - offset).min(128 * 1024)];
            let mut file = fs::File::open(&transfer.path)
                .await
                .map_err(|_| "回复缓冲不可用")?;
            file.seek(std::io::SeekFrom::Start(offset as u64))
                .await
                .map_err(|_| "读取位置不可用")?;
            file.read_exact(&mut buf)
                .await
                .map_err(|_| "回复缓冲读取失败")?;
            return Ok(tauri::ipc::Response::new(buf));
        }
        if let Some(end) = state.end {
            end?;
            return Ok(tauri::ipc::Response::new(Vec::new()));
        }
        progress.changed().await.map_err(|_| "回复传输已关闭")?;
    }
}
#[tauri::command]
pub fn tipsy_stream_close(id: String) {
    if let Some(entry) = transfers().lock().unwrap().get(&id) {
        entry.cancel.send_replace(true);
    }
}

#[tauri::command]
pub async fn tipsy_stream_draft(
    app: AppHandle,
    id: String,
    action: String,
    offset: usize,
) -> Result<tauri::ipc::Response, String> {
    if id.len() != 36 || !id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-') {
        return Err("无效草稿标识".into());
    }
    let path = app
        .path()
        .app_cache_dir()
        .map_err(|_| "无法访问草稿")?
        .join("model-streams")
        .join(format!("{id}.part"));
    let entry = transfers().lock().unwrap().get(&id).cloned();
    match action.as_str() {
        "release" => {
            if let Some(entry) = entry {
                entry
                    .retain
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                entry.cancel.send_replace(true);
            }
            match fs::remove_file(path).await {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    return Err("草稿清理失败".into())
                }
                _ => (),
            }
        }
        "read" => {
            if let Some(entry) = entry {
                entry.cancel.send_replace(true);
            }
            let mut file = fs::File::open(path).await.map_err(|_| "草稿已过期")?;
            file.seek(std::io::SeekFrom::Start(offset as u64))
                .await
                .map_err(|_| "草稿不可读")?;
            let mut buf = vec![0; 128 * 1024];
            let size = file.read(&mut buf).await.map_err(|_| "读取草稿失败")?;
            buf.truncate(size);
            return Ok(tauri::ipc::Response::new(buf));
        }
        _ => return Err("无效草稿操作".into()),
    }
    Ok(tauri::ipc::Response::new(Vec::new()))
}
