use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{
    header::{HeaderMap, HeaderValue, CONTENT_TYPE},
    Client, Url,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, State};
use tokio::{
    fs,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    sync::{watch, Semaphore},
};

const IMAGE_LIMIT: usize = 20 * 1024 * 1024;
const BODY_LIMIT: usize = 32 * 1024 * 1024;
const PACKET_SIZE: usize = 256 * 1024;
const BATCH_LIMIT: usize = 64;
const ACTIVE_LIMIT: usize = BATCH_LIMIT;
const DISK_LIMIT: u64 = 512 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Job {
    id: String,
    url: String,
    approved_origin: String,
    headers: HashMap<String, String>,
    body: String,
    output: Output,
    poll: Option<Poll>,
    uploads: Vec<Upload>,
    seed: Option<u32>,
    binding: Value,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Poll {
    kind: PollKind,
    root: String,
    interval_ms: u64,
    attempts: usize,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum PollKind {
    Moss,
    Comfy,
}
#[derive(Deserialize)]
struct Upload {
    body: String,
    content_type: String,
    node: String,
    input: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Output {
    Openai,
    Gemini,
    Webui,
    Zip,
    Binary,
}

#[derive(Serialize, Deserialize, Clone)]
struct Entry {
    id: String,
    phase: String,
    binding: Value,
    mime: Option<String>,
    seed: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    outcome: Option<String>,
}

pub struct Queue {
    root: PathBuf,
    db: Mutex<Connection>,
    active: Mutex<HashMap<String, watch::Sender<bool>>>,
    slots: Semaphore,
    staging: tokio::sync::Mutex<()>,
}
impl Queue {
    pub fn open(root: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        std::fs::create_dir_all(root.join("input"))?;
        std::fs::create_dir_all(root.join("output"))?;
        let db = Connection::open(root.join("manifest.sqlite"))?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, phase TEXT NOT NULL, record TEXT NOT NULL);")?;
        {
            let mut statement = db.prepare(
                "SELECT id,phase FROM jobs WHERE phase IN ('queued','running','interrupted')",
            )?;
            for row in statement.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })? {
                let (id, phase) = row?;
                if !id_ok(&id) {
                    continue;
                }
                let output = root.join("output").join(&id);
                let finished = std::fs::File::open(&output).ok().and_then(|mut file| {
                    let mut head = [0; 12];
                    file.read_exact(&mut head).ok()?;
                    mime(&head).ok()
                });
                if let Some(kind) = finished {
                    db.execute("UPDATE jobs SET phase='ready', record=json_set(record,'$.mime',?2) WHERE id=?1",params![id,kind])?;
                } else if phase != "interrupted" {
                    db.execute("UPDATE jobs SET phase='interrupted' WHERE id=?1", [&id])?;
                }
            }
        }
        for entry in std::fs::read_dir(root.join("input"))?.flatten() {
            if entry.file_type()?.is_file() {
                let _ = std::fs::remove_file(entry.path());
            }
        }
        for entry in std::fs::read_dir(root.join("output"))?.flatten() {
            if entry.path().extension().is_some_and(|ext| ext == "part") {
                let _ = std::fs::remove_file(entry.path());
            }
        }
        Ok(Self {
            root,
            db: Mutex::new(db),
            active: Mutex::new(HashMap::new()),
            slots: Semaphore::new(2),
            staging: tokio::sync::Mutex::new(()),
        })
    }
    fn input(&self, id: &str) -> PathBuf {
        self.root.join("input").join(id)
    }
    fn output(&self, id: &str) -> PathBuf {
        self.root.join("output").join(id)
    }
    fn state(&self, id: &str, phase: &str) -> Result<(), String> {
        self.db
            .lock()
            .unwrap()
            .execute("UPDATE jobs SET phase=?2 WHERE id=?1", params![id, phase])
            .map(|_| ())
            .map_err(fault)
    }
    fn complete(&self, job: &Job, mime: String, seed: Option<u32>) -> Result<(), String> {
        let entry = Entry {
            id: job.id.clone(),
            phase: "ready".into(),
            binding: job.binding.clone(),
            mime: Some(mime),
            seed,
            outcome: None,
        };
        self.db
            .lock()
            .unwrap()
            .execute(
                "UPDATE jobs SET phase='ready', record=?2 WHERE id=?1",
                params![job.id, serde_json::to_string(&entry).map_err(fault)?],
            )
            .map_err(fault)?;
        Ok(())
    }
}
fn fault(_: impl std::fmt::Display) -> String {
    "后台媒体任务未取得完成回执".into()
}
fn id_ok(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}
fn require_id(id: &str) -> Result<(), String> {
    if !id_ok(id) {
        Err("媒体作业标识无效".into())
    } else {
        Ok(())
    }
}
fn address(url: &str) -> Result<Url, String> {
    let url = Url::parse(url).map_err(fault)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("媒体地址不受支持".into());
    }
    Ok(url)
}
fn same_origin(url: &Url, origin: &str) -> bool {
    url.origin().ascii_serialization() == origin
}
fn safe_token(value: &Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 120
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        })
        .ok_or_else(|| "无效生图任务号".into())
}
fn notify(app: &AppHandle) {
    let _ = app.emit("tipsy-media-queue", ());
}

#[tauri::command]
pub async fn tipsy_media_stage(
    queue: State<'_, Arc<Queue>>,
    id: String,
    offset: usize,
    packet: String,
) -> Result<(), String> {
    require_id(&id)?;
    if packet.len() > PACKET_SIZE.div_ceil(3) * 4 {
        return Err("图片请求分片超过限制".into());
    }
    let bytes = STANDARD.decode(packet).map_err(fault)?;
    if bytes.is_empty()
        || bytes.len() > PACKET_SIZE
        || offset.saturating_add(bytes.len()) > BODY_LIMIT
    {
        return Err("图片请求体超过限制".into());
    }
    let _guard = queue.staging.lock().await;
    let path = queue.input(&id);
    let before = match fs::metadata(&path).await {
        Ok(metadata) => metadata.len(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => 0,
        Err(error) => return Err(fault(error)),
    };
    if before != offset as u64 {
        return Err("图片请求分片偏移不匹配".into());
    }
    check_disk(&queue, bytes.len()).await?;
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .await
        .map_err(fault)?;
    file.write_all(&bytes).await.map_err(fault)?;
    file.flush().await.map_err(fault)
}

#[tauri::command]
pub async fn tipsy_media_submit(
    app: AppHandle,
    queue: State<'_, Arc<Queue>>,
    jobs: Vec<Job>,
    parallel: usize,
) -> Result<Vec<String>, String> {
    let reserved = reserve_jobs(&queue, &jobs, parallel).await;
    let ids = match reserved {
        Ok(ids) => ids,
        Err(error) => {
            for job in &jobs {
                cleanup_inputs(&queue, job).await;
            }
            return Err(error);
        }
    };
    let accepted = jobs.iter().map(|job| job.id.clone()).collect();
    let (pending, duplicates): (Vec<_>, Vec<_>) =
        jobs.into_iter().partition(|job| ids.contains(&job.id));
    let queue = queue.inner().clone();
    if !pending.is_empty() {
        let lease = pending[0].id.clone();
        let kind = if pending[0].binding["owner"].as_str().is_some_and(|owner| owner.starts_with("dev.tipsy-isle.lumina-director:")) { "image" } else { "media" };
        let batch = Arc::new(Semaphore::new(parallel));
        let mut queued = Vec::new();
        for job in pending {
            let (cancel, receiver) = watch::channel(false);
            queue.active.lock().unwrap().insert(job.id.clone(), cancel);
            queued.push((job, receiver));
        }
        let app_worker = app.clone();
        let queue_worker = queue.clone();
        let (started, ready) = tokio::sync::oneshot::channel();
        tauri::async_runtime::spawn(async move {
            let app = app_worker;
            let queue = queue_worker;
            let held = crate::background::control(&app, kind, Some(&lease))
                .await
                .is_ok();
            if !held {
                let _ = app.emit("tipsy-media-protection-denied", ());
            }
            let total = queued.len() as u32;
            if held { crate::background::image_progress(&app, &lease, 0, total).await; }
            let _ = started.send(());
            let mut running = tokio::task::JoinSet::new();
            let deadline = tokio::time::Instant::now() + Duration::from_secs(27 * 60);
            for (job, cancel) in queued {
                running.spawn(run_job(
                    app.clone(),
                    queue.clone(),
                    batch.clone(),
                    job,
                    cancel,
                    deadline,
                ));
            }
            while running.join_next().await.is_some() {
                if held { crate::background::image_progress(&app, &lease, total - running.len() as u32, total).await; }
            }
            if held {
                let _ = crate::background::control(&app, "end", Some(&lease)).await;
            }
        });
        let _ = ready.await;
    }
    for job in duplicates {
        cleanup_inputs(&queue, &job).await;
    }
    notify(&app);
    Ok(accepted)
}

async fn reserve_jobs(
    queue: &Queue,
    jobs: &[Job],
    parallel: usize,
) -> Result<HashSet<String>, String> {
    if jobs.is_empty() || jobs.len() > BATCH_LIMIT || !(1..=2).contains(&parallel) {
        return Err("媒体批次超出限制".into());
    }
    let mut ids = HashSet::new();
    for job in jobs {
        require_id(&job.id)?;
        require_id(&job.body)?;
        if !ids.insert(&job.id)
            || job.uploads.len() > 2
            || !same_origin(&address(&job.url)?, &job.approved_origin)
            || job.binding.to_string().len() > 64_000
        {
            return Err("媒体作业超出限制".into());
        }
        if let Some(poll) = &job.poll {
            if !same_origin(&address(&poll.root)?, &job.approved_origin)
                || !(400..=10_000).contains(&poll.interval_ms)
                || !(1..=360).contains(&poll.attempts)
            {
                return Err("轮询规则不受支持".into());
            }
        }
        for upload in &job.uploads {
            require_id(&upload.body)?;
        }
        for token in std::iter::once(&job.body).chain(job.uploads.iter().map(|upload| &upload.body))
        {
            if !fs::metadata(queue.input(token))
                .await
                .map_err(fault)?
                .is_file()
            {
                return Err("暂存图片请求丢失".into());
            }
        }
    }
    let mut pending = HashSet::new();
    {
        let mut db = queue.db.lock().unwrap();
        let tx = db.transaction().map_err(fault)?;
        let count: usize = tx
            .query_row(
                "SELECT count(*) FROM jobs WHERE phase IN ('queued','running')",
                [],
                |row| row.get(0),
            )
            .map_err(fault)?;
        for job in jobs {
            let exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=?1)",
                    [&job.id],
                    |row| row.get(0),
                )
                .map_err(fault)?;
            if exists {
                continue;
            }
            if count + pending.len() >= ACTIVE_LIMIT {
                return Err("后台媒体队列已满".into());
            }
            let entry = Entry {
                id: job.id.clone(),
                phase: "queued".into(),
                binding: job.binding.clone(),
                mime: None,
                seed: job.seed,
                outcome: None,
            };
            tx.execute(
                "INSERT INTO jobs VALUES(?1,'queued',?2)",
                params![job.id, serde_json::to_string(&entry).map_err(fault)?],
            )
            .map_err(fault)?;
            pending.insert(job.id.clone());
        }
        tx.commit().map_err(fault)?;
    }
    Ok(pending)
}

async fn cleanup_inputs(queue: &Queue, job: &Job) {
    for token in std::iter::once(&job.body).chain(job.uploads.iter().map(|upload| &upload.body)) {
        if id_ok(token) {
            let _ = fs::remove_file(queue.input(token)).await;
        }
    }
}
async fn cancelled(receiver: &mut watch::Receiver<bool>) {
    if !*receiver.borrow() {
        let _ = receiver.changed().await;
    }
}
async fn run_job(
    app: AppHandle,
    queue: Arc<Queue>,
    batch: Arc<Semaphore>,
    job: Job,
    mut cancel: watch::Receiver<bool>,
    deadline: tokio::time::Instant,
) {
    let pending = async {
        let _batch = batch.acquire().await.map_err(fault)?;
        let _global = queue.slots.acquire().await.map_err(fault)?;
        queue.state(&job.id, "running")?;
        notify(&app);
        tokio::time::timeout(Duration::from_secs(480), execute(&queue, &job))
            .await
            .map_err(fault)?
    };
    let result = tokio::select! {biased; _=cancelled(&mut cancel)=>None, result=tokio::time::timeout_at(deadline,pending)=>Some(result.map_err(fault).and_then(|result|result))};
    match result {
        Some(Ok((mime, seed))) => {
            if queue.complete(&job, mime, seed).is_err() {
                let _ = queue.state(&job.id, "interrupted");
            }
        }
        Some(Err(_)) => {
            let _ = queue.state(&job.id, "failed");
        }
        None => {
            let _ = queue.state(&job.id, "cancelled");
        }
    }
    let _ = fs::remove_file(queue.output(&job.id).with_extension("part")).await;
    cleanup_inputs(&queue, &job).await;
    queue.active.lock().unwrap().remove(&job.id);
    notify(&app);
}

#[tauri::command]
pub async fn tipsy_media_manifest(
    queue: State<'_, Arc<Queue>>,
    id: Option<String>,
) -> Result<Value, String> {
    let db = queue.db.lock().unwrap();
    let query="SELECT phase, record FROM jobs WHERE (?1 IS NULL AND phase!='acknowledged') OR id=?1 ORDER BY rowid DESC LIMIT 128";
    let mut statement = db.prepare_cached(query).map_err(fault)?;
    let entries = statement
        .query_map([id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(fault)?;
    let mut result = Vec::new();
    for row in entries {
        let (phase, record) = row.map_err(fault)?;
        let mut entry: Entry = serde_json::from_str(&record).map_err(fault)?;
        entry.phase = phase;
        result.push(entry);
    }
    serde_json::to_value(result).map_err(fault)
}

#[tauri::command]
pub async fn tipsy_media_result(
    queue: State<'_, Arc<Queue>>,
    id: String,
    offset: usize,
) -> Result<tauri::ipc::Response, String> {
    require_id(&id)?;
    if offset > IMAGE_LIMIT {
        return Err("图片读取偏移无效".into());
    }
    let mut file = fs::File::open(queue.output(&id)).await.map_err(fault)?;
    file.seek(std::io::SeekFrom::Start(offset as u64))
        .await
        .map_err(fault)?;
    let mut bytes = Vec::with_capacity(PACKET_SIZE);
    file.take(PACKET_SIZE as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(fault)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn tipsy_media_control(
    queue: State<'_, Arc<Queue>>,
    id: String,
    action: String,
) -> Result<(), String> {
    require_id(&id)?;
    match action.as_str() {
        "cancel" => {
            if let Some(sender) = queue.active.lock().unwrap().get(&id) {
                sender.send_replace(true);
            }
        }
        "discard" => {
            let _ = fs::remove_file(queue.input(&id)).await;
        }
        "ack" => {
            let phase: Option<String> = queue
                .db
                .lock()
                .unwrap()
                .query_row("SELECT phase FROM jobs WHERE id=?1", [&id], |row| {
                    row.get(0)
                })
                .optional()
                .map_err(fault)?;
            if phase
                .as_deref()
                .is_some_and(|phase| !matches!(phase, "queued" | "running"))
            {
                let path = queue.output(&id);
                match fs::remove_file(path).await {
                    Ok(()) => (),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                    Err(error) => return Err(fault(error)),
                };
                let db = queue.db.lock().unwrap();
                db.execute("UPDATE jobs SET phase='acknowledged', record=json_object('id',id,'phase','acknowledged','binding',json_object('owner',json_extract(record,'$.binding.owner')),'mime',NULL,'seed',NULL,'outcome',phase) WHERE id=?1 AND phase!='acknowledged'",[&id]).map_err(fault)?;
            }
        }
        _ => return Err("未知媒体操作".into()),
    }
    Ok(())
}

async fn download(request: reqwest::RequestBuilder, limit: usize) -> Result<Vec<u8>, String> {
    let mut res = request.send().await.map_err(fault)?;
    if !res.status().is_success() {
        return Err(format!("媒体服务 HTTP {}", res.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(fault)? {
        if bytes.len() + chunk.len() > limit {
            return Err("图片响应超过限制".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
async fn json_get(client: &Client, url: Url, headers: &HeaderMap) -> Result<Value, String> {
    let mut headers = headers.clone();
    headers.remove(CONTENT_TYPE);
    serde_json::from_slice(&download(client.get(url).headers(headers), BODY_LIMIT).await?)
        .map_err(fault)
}
fn output_json(bytes: &[u8]) -> Result<Value, String> {
    serde_json::from_slice(bytes).map_err(fault)
}
fn mime(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Ok("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Ok("image/jpeg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Ok("image/webp")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Ok("image/gif")
    } else {
        Err("服务未返回受支持的图像".into())
    }
}
fn image_data(value: &str) -> Result<Vec<u8>, String> {
    let encoded = if value.starts_with("data:image/") {
        value
            .split_once(";base64,")
            .map(|(_, payload)| payload)
            .ok_or("图像格式无效")?
    } else {
        value
    };
    if encoded.len() > IMAGE_LIMIT * 4 / 3 + 4 {
        return Err("图片超过 20 MiB".into());
    }
    STANDARD.decode(encoded).map_err(fault)
}
async fn remote_image(client: &Client, raw: &str, origin: &str) -> Result<Vec<u8>, String> {
    if raw.starts_with("data:image/") {
        return image_data(raw);
    }
    let url = address(raw)?;
    let local = |host: &str| {
        host == "localhost"
            || host.ends_with(".local")
            || host == "tauri.localhost"
            || host
                .parse::<std::net::IpAddr>()
                .is_ok_and(|address| match address {
                    std::net::IpAddr::V4(ip) => {
                        ip.is_loopback()
                            || ip.is_private()
                            || ip.is_link_local()
                            || ip.is_unspecified()
                    }
                    std::net::IpAddr::V6(ip) => {
                        ip.is_loopback()
                            || ip.is_unspecified()
                            || ip.is_unique_local()
                            || ip.is_unicast_link_local()
                            || ip.to_ipv4_mapped().is_some()
                    }
                })
    };
    if !same_origin(&url, origin)
        && url
            .host_str()
            .is_some_and(|host| local(host.trim_matches(['[', ']'])))
    {
        return Err("不允许的图片结果地址".into());
    }
    download(client.get(url), IMAGE_LIMIT).await
}
fn first(value: &Value) -> &Value {
    ["/data/0", "/images/0", "/output/images/0"]
        .into_iter()
        .find_map(|path| value.pointer(path))
        .unwrap_or(&Value::Null)
}

async fn execute(queue: &Queue, job: &Job) -> Result<(String, Option<u32>), String> {
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(300))
        .tcp_keepalive(Duration::from_secs(45))
        .build()
        .map_err(fault)?;
    let headers = HeaderMap::try_from(&job.headers).map_err(fault)?;
    let mut body = fs::read(queue.input(&job.body)).await.map_err(fault)?;
    if !job.uploads.is_empty() {
        let Some(Poll {
            kind: PollKind::Comfy,
            root,
            ..
        }) = &job.poll
        else {
            return Err("此传输不支持工作流上传".into());
        };
        let mut graph = output_json(&body)?;
        for upload in &job.uploads {
            let mut upload_headers = headers.clone();
            upload_headers.insert(
                CONTENT_TYPE,
                HeaderValue::from_str(&upload.content_type).map_err(fault)?,
            );
            let response = download(
                client
                    .post(address(&format!("{root}/upload/image"))?)
                    .headers(upload_headers)
                    .body(fs::read(queue.input(&upload.body)).await.map_err(fault)?),
                256 * 1024,
            )
            .await?;
            let result = output_json(&response)?;
            let name = result["name"]
                .as_str()
                .filter(|value| !value.is_empty() && value.len() <= 512)
                .ok_or("未收到参考图上传回执")?;
            let input = graph
                .get_mut("prompt")
                .and_then(|graph| graph.get_mut(&upload.node))
                .and_then(|node| node.get_mut("inputs"))
                .and_then(Value::as_object_mut)
                .ok_or("无效工作流输入")?;
            input.insert(upload.input.clone(), Value::String(name.into()));
        }
        body = serde_json::to_vec(&graph).map_err(fault)?;
    }
    let raw = download(
        client
            .post(address(&job.url)?)
            .headers(headers.clone())
            .body(body),
        BODY_LIMIT,
    )
    .await?;
    let mut seed = job.seed;
    let bytes = match job.output {
        Output::Zip => zip_image(&raw)?,
        Output::Binary => {
            if let Some(Poll {
                kind: PollKind::Comfy,
                root,
                interval_ms,
                attempts,
            }) = &job.poll
            {
                let result = output_json(&raw)?;
                let id = safe_token(&result["prompt_id"])?;
                let mut result = None;
                for _ in 0..*attempts {
                    let status =
                        json_get(&client, address(&format!("{root}/history/{id}"))?, &headers)
                            .await?;
                    let record = &status[id];
                    if record.pointer("/status/status_str").and_then(Value::as_str) == Some("error")
                    {
                        return Err("工作流执行失败".into());
                    }
                    let image = record["outputs"].as_object().and_then(|items| {
                        items.values().find_map(|item| item.pointer("/images/0"))
                    });
                    if let Some(image) = image {
                        let mut url = address(&format!("{root}/view"))?;
                        for field in ["filename", "subfolder", "type"] {
                            url.query_pairs_mut()
                                .append_pair(field, image[field].as_str().unwrap_or(""));
                        }
                        let mut view_headers = headers.clone();
                        view_headers.remove(CONTENT_TYPE);
                        result = Some(
                            download(client.get(url).headers(view_headers), IMAGE_LIMIT).await?,
                        );
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(*interval_ms)).await;
                }
                result.ok_or("工作流轮询超时")?
            } else {
                raw
            }
        }
        Output::Gemini => {
            let result = output_json(&raw)?;
            let data = result
                .pointer("/candidates/0/content/parts")
                .and_then(Value::as_array)
                .and_then(|parts| {
                    parts
                        .iter()
                        .find_map(|part| part.pointer("/inlineData/data").and_then(Value::as_str))
                })
                .ok_or("未收到图像")?;
            image_data(data)?
        }
        Output::Webui => {
            let result = output_json(&raw)?;
            seed = result["info"]
                .as_str()
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                .and_then(|info| info["seed"].as_u64())
                .and_then(|value| u32::try_from(value).ok())
                .or(seed);
            image_data(
                result
                    .pointer("/images/0")
                    .and_then(Value::as_str)
                    .ok_or("未收到图像")?,
            )?
        }
        Output::Openai => {
            let mut result = output_json(&raw)?;
            if let Some(Poll {
                kind: PollKind::Moss,
                root,
                interval_ms,
                attempts,
            }) = &job.poll
            {
                if first(&result).is_null() && result["task_id"].is_string() {
                    let id = safe_token(&result["task_id"])?.to_owned();
                    for _ in 0..*attempts {
                        result =
                            json_get(&client, address(&format!("{root}/tasks/{id}"))?, &headers)
                                .await?;
                        let phase = result["status"].as_str().unwrap_or("").to_ascii_lowercase();
                        if matches!(phase.as_str(), "failed" | "error" | "cancelled") {
                            return Err("异步生图失败".into());
                        }
                        if !first(&result).is_null()
                            || result.pointer("/output/url").is_some()
                            || matches!(phase.as_str(), "success" | "succeeded" | "completed")
                        {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(*interval_ms)).await;
                    }
                }
                seed = result["seed"]
                    .as_u64()
                    .and_then(|value| u32::try_from(value).ok())
                    .or(seed);
            }
            let image = first(&result);
            if let Some(url) = image["url"]
                .as_str()
                .or_else(|| result.pointer("/output/url").and_then(Value::as_str))
            {
                remote_image(&client, url, &job.approved_origin).await?
            } else {
                image_data(image["b64_json"].as_str().ok_or("未收到图像")?)?
            }
        }
    };
    if bytes.len() > IMAGE_LIMIT {
        return Err("图片超过 20 MiB".into());
    }
    let mime = mime(&bytes)?.to_owned();
    let path = queue.output(&job.id);
    let part = path.with_extension("part");
    let _guard = queue.staging.lock().await;
    check_disk(queue, bytes.len()).await?;
    write_result(&part, &path, bytes).await?;
    Ok((mime, seed))
}

async fn check_disk(queue: &Queue, extra: usize) -> Result<(), String> {
    let mut size = extra as u64;
    for folder in ["input", "output"] {
        let mut entries = fs::read_dir(queue.root.join(folder)).await.map_err(fault)?;
        while let Some(entry) = entries.next_entry().await.map_err(fault)? {
            match entry.metadata().await {
                Ok(metadata) => size = size.saturating_add(metadata.len()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                Err(error) => return Err(fault(error)),
            }
        }
    }
    if size > DISK_LIMIT {
        return Err("后台媒体暂存空间已满".into());
    }
    Ok(())
}

async fn write_result(part: &Path, path: &Path, bytes: Vec<u8>) -> Result<(), String> {
    let mut file = fs::File::create(part).await.map_err(fault)?;
    file.write_all(&bytes).await.map_err(fault)?;
    file.sync_all().await.map_err(fault)?;
    drop(file);
    fs::rename(part, path).await.map_err(fault)
}

fn zip_image(raw: &[u8]) -> Result<Vec<u8>, String> {
    let u16_at = |index: usize| -> Option<usize> {
        Some(u16::from_le_bytes(raw.get(index..index + 2)?.try_into().ok()?) as usize)
    };
    let u32_at = |index: usize| -> Option<usize> {
        Some(u32::from_le_bytes(raw.get(index..index + 4)?.try_into().ok()?) as usize)
    };
    let read = || -> Option<Vec<u8>> {
        let end = (raw.len().saturating_sub(65557)..raw.len().checked_sub(21)?)
            .rev()
            .find(|&index| {
                u32_at(index) == Some(0x06054b50)
                    && u16_at(index + 20).is_some_and(|len| index + 22 + len == raw.len())
            })?;
        let count = u16_at(end + 10)?;
        if count > 128 || u16_at(end + 4)? != 0 || u16_at(end + 6)? != 0 {
            return None;
        }
        let mut at = u32_at(end + 16)?;
        for _ in 0..count {
            if at >= end || u32_at(at)? != 0x02014b50 {
                return None;
            }
            let length = u16_at(at + 28)?;
            let name = std::str::from_utf8(raw.get(at + 46..at + 46 + length)?)
                .ok()?
                .to_ascii_lowercase();
            if [".png", ".webp", ".jpg", ".jpeg"]
                .iter()
                .any(|suffix| name.ends_with(suffix))
            {
                let size = u32_at(at + 24)?;
                let local = u32_at(at + 42)?;
                if size == 0
                    || size > IMAGE_LIMIT
                    || u16_at(at + 8)? & 1 != 0
                    || u32_at(local)? != 0x04034b50
                {
                    return None;
                }
                let start = local + 30 + u16_at(local + 26)? + u16_at(local + 28)?;
                let end = start + u32_at(at + 20)?;
                if end > at {
                    return None;
                }
                let compressed = raw.get(start..end)?;
                let bytes = match u16_at(at + 10)? {
                    0 => compressed.to_vec(),
                    8 => {
                        let mut bytes = Vec::new();
                        flate2::read::DeflateDecoder::new(compressed)
                            .take(size as u64 + 1)
                            .read_to_end(&mut bytes)
                            .ok()?;
                        bytes
                    }
                    _ => return None,
                };
                return (size == bytes.len()).then_some(bytes);
            }
            at += 46 + length + u16_at(at + 30)? + u16_at(at + 32)?;
        }
        None
    };
    read().ok_or_else(|| "无法读取生图 ZIP".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tiny_http::{Header, Response, Server};

    #[test]
    fn paid_multipart_posts_once_then_polls_and_saves_png() {
        let temp = tempfile::tempdir().unwrap();
        let queue = Queue::open(temp.path().join("queue")).unwrap();
        let server = Server::http("127.0.0.1:0").unwrap();
        let root = format!("http://{}", server.server_addr());
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        let encoded = STANDARD.encode(&png);
        let backend = std::thread::spawn(move || {
            let mut start = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(start.method().as_str(), "POST");
            assert_eq!(start.url(), "/images/generations");
            assert!(start
                .headers()
                .iter()
                .any(|header| header.field.equiv("Content-Type")
                    && header.value.as_str().contains("boundary=test")));
            let mut body = Vec::new();
            start.as_reader().read_to_end(&mut body).unwrap();
            assert_eq!(body, b"--test\r\nreference bytes\r\n--test--");
            start
                .respond(Response::from_string(r#"{"task_id":"one"}"#))
                .unwrap();
            let queued = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(queued.method().as_str(), "GET");
            assert_eq!(queued.url(), "/tasks/one");
            queued
                .respond(Response::from_string(r#"{"status":"running"}"#))
                .unwrap();
            let done = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(done.method().as_str(), "GET");
            done.respond(
                Response::from_string(format!(
                    r#"{{"status":"success","data":[{{"b64_json":"{encoded}"}}]}}"#
                ))
                .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
            )
            .unwrap();
            assert!(server
                .recv_timeout(Duration::from_millis(200))
                .unwrap()
                .is_none());
        });
        let job = Job {
            id: "a".repeat(64),
            url: format!("{root}/images/generations"),
            approved_origin: root.clone(),
            headers: HashMap::from([(
                "Content-Type".into(),
                "multipart/form-data; boundary=test".into(),
            )]),
            body: "b".repeat(64),
            output: Output::Openai,
            poll: Some(Poll {
                kind: PollKind::Moss,
                root,
                interval_ms: 400,
                attempts: 3,
            }),
            uploads: vec![],
            seed: None,
            binding: Value::Null,
        };
        std::fs::write(
            queue.input(&job.body),
            b"--test\r\nreference bytes\r\n--test--",
        )
        .unwrap();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        assert_eq!(
            runtime.block_on(execute(&queue, &job)).unwrap().0,
            "image/png"
        );
        assert_eq!(std::fs::read(queue.output(&job.id)).unwrap(), png);
        backend.join().unwrap();
    }

    #[test]
    fn reopen_recovers_renamed_image_and_does_not_requeue_uncertain_post() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("queue");
        let complete = "c".repeat(64);
        let unknown = "d".repeat(64);
        let queue = Queue::open(root.clone()).unwrap();
        for id in [&complete, &unknown] {
            let record = serde_json::to_string(&Entry {
                id: id.clone(),
                phase: "running".into(),
                binding: serde_json::json!({"owner":"test"}),
                mime: None,
                seed: None,
                outcome: None,
            })
            .unwrap();
            queue
                .db
                .lock()
                .unwrap()
                .execute(
                    "INSERT INTO jobs VALUES(?1,'running',?2)",
                    params![id, record],
                )
                .unwrap();
        }
        std::fs::File::create(queue.output(&complete))
            .unwrap()
            .write_all(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            .unwrap();
        drop(queue);
        let reopened = Queue::open(root).unwrap();
        let db = reopened.db.lock().unwrap();
        let phases = db
            .prepare("SELECT phase FROM jobs ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(phases, ["ready", "interrupted"]);
    }

    #[test]
    fn reservation_is_atomic_and_identifiers_survive_acknowledgement() {
        let temp = tempfile::tempdir().unwrap();
        let queue = Queue::open(temp.path().join("queue")).unwrap();
        let first_id = "a".repeat(64);
        let second_id = "b".repeat(64);
        let first_body = "c".repeat(64);
        let second_body = "d".repeat(64);
        let job = |id: String, body: String| Job {
            id,
            body,
            url: "https://example.invalid/images/generations".into(),
            approved_origin: "https://example.invalid".into(),
            headers: HashMap::new(),
            output: Output::Openai,
            poll: None,
            uploads: vec![],
            seed: None,
            binding: serde_json::json!({"owner":"test"}),
        };
        let first = job(first_id.clone(), first_body);
        let second = job(second_id.clone(), second_body);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            fs::write(queue.input(&first.body), b"{}").await.unwrap();
            let jobs = [first, second];
            assert!(reserve_jobs(&queue, &jobs, 1).await.is_err());
            assert_eq!(
                queue
                    .db
                    .lock()
                    .unwrap()
                    .query_row("SELECT count(*) FROM jobs", [], |row| row.get::<_, u32>(0))
                    .unwrap(),
                0
            );
            fs::write(queue.input(&jobs[1].body), b"{}").await.unwrap();
            assert_eq!(
                reserve_jobs(&queue, &jobs, 1).await.unwrap(),
                HashSet::from([first_id.clone(), second_id.clone()])
            );
            queue.state(&first_id, "acknowledged").unwrap();
            assert!(reserve_jobs(&queue, &jobs, 2).await.unwrap().is_empty());
        });
    }

    #[test]
    fn comfy_upload_replaces_content_type_instead_of_duplicating() {
        let temp = tempfile::tempdir().unwrap();
        let queue = Queue::open(temp.path().join("queue")).unwrap();
        let server = Server::http("127.0.0.1:0").unwrap();
        let root = format!("http://{}", server.server_addr());
        let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        let png_clone = png.clone();
        let backend = std::thread::spawn(move || {
            let content_types = |headers: &[tiny_http::Header]| -> Vec<String> {
                headers
                    .iter()
                    .filter(|header| header.field.equiv("Content-Type"))
                    .map(|header| header.value.as_str().to_string())
                    .collect()
            };

            let mut upload_req = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(upload_req.method().as_str(), "POST");
            assert_eq!(upload_req.url(), "/upload/image");
            assert_eq!(
                content_types(upload_req.headers()),
                vec!["multipart/form-data; boundary=comfytest"]
            );
            let mut upload_body = Vec::new();
            upload_req.as_reader().read_to_end(&mut upload_body).unwrap();
            assert_eq!(upload_body, b"--comfytest\r\npng bytes\r\n--comfytest--");
            upload_req
                .respond(
                    Response::from_string(r#"{"name":"uploaded-ref.png"}"#)
                        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
                )
                .unwrap();

            let mut prompt_req = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(prompt_req.method().as_str(), "POST");
            assert_eq!(prompt_req.url(), "/prompt");
            assert_eq!(
                content_types(prompt_req.headers()),
                vec!["application/json"]
            );
            let mut prompt_body = Vec::new();
            prompt_req.as_reader().read_to_end(&mut prompt_body).unwrap();
            let submitted: Value = serde_json::from_slice(&prompt_body).unwrap();
            assert_eq!(
                submitted["prompt"]["1"]["inputs"]["image"],
                Value::String("uploaded-ref.png".into())
            );
            prompt_req
                .respond(
                    Response::from_string(r#"{"prompt_id":"job123"}"#)
                        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
                )
                .unwrap();

            let history_req = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(history_req.method().as_str(), "GET");
            assert_eq!(history_req.url(), "/history/job123");
            assert!(content_types(history_req.headers()).is_empty());
            history_req
                .respond(
                    Response::from_string(
                        r#"{"job123":{"outputs":{"13":{"images":[{"filename":"out.png","subfolder":"","type":"output"}]}}}}"#,
                    )
                    .with_header(Header::from_bytes("Content-Type", "application/json").unwrap()),
                )
                .unwrap();

            let view_req = server
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
            assert_eq!(view_req.method().as_str(), "GET");
            assert_eq!(view_req.url(), "/view?filename=out.png&subfolder=&type=output");
            assert!(content_types(view_req.headers()).is_empty());
            view_req.respond(Response::from_data(png_clone)).unwrap();
        });

        let job_id = "e".repeat(64);
        let body_id = "f".repeat(64);
        let upload_id = "1".repeat(64);
        std::fs::write(
            queue.input(&body_id),
            br#"{"prompt":{"1":{"class_type":"LoadImage","inputs":{"image":"placeholder"}}}}"#,
        )
        .unwrap();
        std::fs::write(
            queue.input(&upload_id),
            b"--comfytest\r\npng bytes\r\n--comfytest--",
        )
        .unwrap();
        let job = Job {
            id: job_id,
            url: format!("{root}/prompt"),
            approved_origin: root.clone(),
            headers: HashMap::from([("content-type".into(), "application/json".into())]),
            body: body_id,
            output: Output::Binary,
            poll: Some(Poll {
                kind: PollKind::Comfy,
                root,
                interval_ms: 100,
                attempts: 3,
            }),
            uploads: vec![Upload {
                body: upload_id,
                content_type: "multipart/form-data; boundary=comfytest".into(),
                node: "1".into(),
                input: "image".into(),
            }],
            seed: Some(42),
            binding: Value::Null,
        };
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        assert_eq!(
            runtime.block_on(execute(&queue, &job)).unwrap(),
            ("image/png".into(), Some(42))
        );
        assert_eq!(std::fs::read(queue.output(&job.id)).unwrap(), png);
        backend.join().unwrap();
    }
}
