//! Windows 原生插件全文索引。每个签名身份独占数据库，集合共用该身份的配额。
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::State;
use triviumdb::database::config::Config;
use triviumdb::index::text::TextIndexDocument;
use triviumdb::query::tql_executor::{QueryControl, TqlValue};
use triviumdb::storage::wal::SyncMode;
use triviumdb::{Database, TriviumError};

#[cfg(test)]
mod tests;

const DOCUMENT_LIMIT: usize = 5000;

#[derive(Debug, Serialize)]
pub(crate) struct Failure {
    code: &'static str,
    message: String,
}

impl Failure {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
    fn host(message: impl Into<String>) -> Self {
        Self::new("HOST_ERROR", message)
    }
}

impl From<TriviumError> for Failure {
    fn from(error: TriviumError) -> Self {
        let code = match error.underlying() {
            TriviumError::QueryCancelled => "CANCELLED",
            TriviumError::QueryDeadlineExceeded => "TIMEOUT",
            _ => "HOST_ERROR",
        };
        Self::new(code, format!("全文索引操作失败（{}）", error.code()))
    }
}

type Result<T> = std::result::Result<T, Failure>;

#[derive(Deserialize)]
pub(crate) struct Job {
    owner: String,
    collection: String,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Action {
    Put { documents: Vec<Value> },
    Remove { ids: Vec<String> },
    Search { text: String, limit: usize },
}

struct Index {
    db: Database<f32>,
    keys: HashMap<(String, String), u64>,
}

impl Index {
    fn open(path: &Path) -> Result<Self> {
        let config = Config {
            dim: 1,
            auto_build_quiver: false,
            sync_mode: SyncMode::Full,
            ..Config::default()
        };
        let mut db = Database::open_with_config(
            path.to_str().ok_or_else(|| Failure::host("索引路径无效"))?,
            config,
        )?;
        let mut keys = HashMap::new();
        let mut texts = Vec::new();
        // 正文和业务键在同一 WAL 事务中提交。重新打开时用它们恢复独立的 BM25 登记。
        for id in db.get_all_ids()? {
            let row = db
                .get_payload(id)?
                .ok_or_else(|| Failure::host("索引缺少文档"))?;
            let field = |name: &str| {
                row[name]
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| Failure::host("索引文档格式无效"))
            };
            if keys
                .insert((field("collection")?, field("docId")?), id)
                .is_some()
            {
                return Err(Failure::host("索引中存在重复文档"));
            }
            texts.push(TextIndexDocument {
                id,
                text: field("text")?,
                keywords: vec![],
            });
        }
        db.rebuild_text_index(&texts)?;
        // 使用内核的后台检查点，持续续写时也可以回收已发布的 WAL。
        db.enable_auto_compaction(Duration::from_secs(300))?;
        Ok(Self { db, keys })
    }

    fn put(&mut self, collection: &str, documents: Vec<Value>) -> Result<()> {
        if documents.is_empty() || documents.len() > 64 {
            return Err(Failure::new(
                "INVALID_ARGUMENT",
                "每批应包含 1 至 64 条索引文档",
            ));
        }
        // 同批重复编号按最后一条处理，与 SDK 的覆盖写入语义相同。
        let mut batch = BTreeMap::new();
        for doc in documents {
            let id = doc["id"]
                .as_str()
                .filter(|id| !id.is_empty() && id.encode_utf16().count() <= 180);
            let text = doc["text"]
                .as_str()
                .filter(|s| s.encode_utf16().count() <= 24_000);
            let (Some(id), Some(text)) = (id, text) else {
                return Err(Failure::new("INVALID_ARGUMENT", "索引文档编号或正文无效"));
            };
            if doc.get("vector").is_some() {
                return Err(Failure::new("INVALID_ARGUMENT", "全文集合仅接受文本"));
            }
            let key = (collection.to_owned(), id.to_owned());
            let mut row = json!({ "collection": collection, "docId": id, "text": text });
            if let Some(value) = doc.get("value") {
                row["value"] = value.clone();
            }
            batch.insert(key, row);
        }
        let new_count = batch.keys().filter(|k| !self.keys.contains_key(*k)).count();
        if self.keys.len() + new_count > DOCUMENT_LIMIT {
            return Err(Failure::new("QUOTA_EXCEEDED", "该插件的全文索引已满"));
        }
        let mut changes = Vec::new();
        for (key, row) in batch {
            let old = self.keys.get(&key).copied();
            if let Some(id) = old {
                if self.db.get_payload(id)?.as_ref() == Some(&row) {
                    continue;
                }
            }
            changes.push((key, old, row));
        }
        if changes.is_empty() {
            return Ok(());
        }
        let mut tx = self.db.begin_tx();
        for (_, previous, row) in &changes {
            if let Some(id) = previous {
                tx.update_payload(*id, row.clone());
            } else {
                tx.insert(&[1.0], row.clone());
            }
        }
        let mut inserted = tx.commit()?.into_iter();
        for (key, old, row) in changes {
            let id = old
                .or_else(|| inserted.next())
                .ok_or_else(|| Failure::host("索引写入回执不完整"))?;
            self.db
                .index_text(id, row["text"].as_str().expect("已校验索引正文"))?;
            self.keys.insert(key, id);
        }
        Ok(())
    }

    fn remove(&mut self, collection: &str, ids: Vec<String>) -> Result<()> {
        if ids.len() > 100 {
            return Err(Failure::new("INVALID_ARGUMENT", "每批最多删除 100 条文档"));
        }
        let mut keys = BTreeMap::new();
        for id in ids {
            let key = (collection.to_owned(), id);
            if let Some(node) = self.keys.get(&key) {
                keys.insert(key, *node);
            }
        }
        if !keys.is_empty() {
            self.db
                .delete_many_atomic(&keys.values().copied().collect::<Vec<_>>())?;
            for key in keys.into_keys() {
                self.keys.remove(&key);
            }
        }
        Ok(())
    }

    fn search(
        &self,
        collection: &str,
        text: &str,
        limit: usize,
        control: QueryControl,
    ) -> Result<Value> {
        if text.is_empty() || text.encode_utf16().count() > 1200 || !(1..=50).contains(&limit) {
            return Err(Failure::new("INVALID_ARGUMENT", "全文检索参数超出范围"));
        }
        // TEXT 接受 JSON 双引号字符串。先按集合过滤，再对该集合排序和截断。
        let query = format!("TEXT BM25 {} TOP {DOCUMENT_LIMIT} AS h WITH h WHERE h.collection == {} RETURN h.docId AS doc, text_score(h) AS score ORDER BY score DESC, doc ASC LIMIT {limit}", json!(text), json!(collection));
        let rows = self.db.tql_with_control(&query, control.clone())?;
        let mut hits = Vec::with_capacity(rows.len());
        for row in rows {
            control.check()?;
            let (Some(TqlValue::String(doc)), Some(TqlValue::Float(score))) =
                (row.get("doc"), row.get("score"))
            else {
                return Err(Failure::host("全文检索结果格式无效"));
            };
            let key = (collection.to_owned(), doc.clone());
            let id = self
                .keys
                .get(&key)
                .ok_or_else(|| Failure::host("索引结果缺少业务编号"))?;
            let stored = self
                .db
                .get_payload(*id)?
                .ok_or_else(|| Failure::host("索引结果缺少正文"))?;
            let excerpt: String = stored["text"]
                .as_str()
                .ok_or_else(|| Failure::host("索引正文无效"))?
                .chars()
                .take(400)
                .collect();
            let mut hit = json!({ "id": doc, "score": score, "excerpt": excerpt });
            if let Some(value) = stored.get("value") {
                hit["value"] = value.clone();
            }
            hits.push(hit);
        }
        Ok(Value::Array(hits))
    }
}

type Slot = Arc<Mutex<Option<Index>>>;

pub(crate) struct Indexes {
    root: PathBuf,
    slots: Mutex<HashMap<String, Slot>>,
    queries: Mutex<HashMap<String, QueryControl>>,
}

impl Indexes {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            slots: Mutex::new(HashMap::new()),
            queries: Mutex::new(HashMap::new()),
        }
    }

    fn run(&self, job: Job, control: QueryControl) -> Result<Value> {
        let slot = self
            .slots
            .lock()
            .map_err(|_| Failure::host("索引目录不可用"))?
            .entry(job.owner.clone())
            .or_default()
            .clone();
        let mut slot = slot.lock().map_err(|_| Failure::host("索引不可用"))?;
        control.check()?;
        if slot.is_none() {
            std::fs::create_dir_all(&self.root)
                .map_err(|e| Failure::host(format!("无法打开索引目录：{e}")))?;
            let path = self
                .root
                .join(format!("{:x}.tdb", Sha256::digest(job.owner.as_bytes())));
            *slot = Some(Index::open(&path)?);
        }
        let index = slot.as_mut().expect("索引已打开");
        let result = match job.action {
            Action::Put { documents } => {
                index.put(&job.collection, documents).map(|()| Value::Null)
            }
            Action::Remove { ids } => index.remove(&job.collection, ids).map(|()| Value::Null),
            Action::Search { text, limit } => index.search(&job.collection, &text, limit, control),
        };
        // 正文可能已提交而文本登记尚未完成。下次操作必须从持久正文重建。
        if result.as_ref().is_err_and(|e| e.code == "HOST_ERROR") {
            *slot = None;
        }
        result
    }
}

#[tauri::command]
pub(crate) async fn tipsy_index_run(
    job: Job,
    request_id: String,
    state: State<'_, Arc<Indexes>>,
) -> Result<Value> {
    let search = matches!(job.action, Action::Search { .. });
    let control = if search {
        QueryControl::with_deadline(Instant::now() + Duration::from_secs(8))
    } else {
        QueryControl::default()
    };
    let store = Arc::clone(state.inner());
    if search {
        state
            .queries
            .lock()
            .map_err(|_| Failure::host("查询登记不可用"))?
            .insert(request_id.clone(), control.clone());
    }
    let result = tauri::async_runtime::spawn_blocking(move || store.run(job, control)).await;
    if search {
        state
            .queries
            .lock()
            .map_err(|_| Failure::host("查询登记不可用"))?
            .remove(&request_id);
    }
    result.map_err(|_| Failure::host("全文索引任务中断"))?
}

#[tauri::command]
pub(crate) fn tipsy_index_cancel(request_id: String, state: State<'_, Arc<Indexes>>) -> Result<()> {
    if let Some(control) = state
        .queries
        .lock()
        .map_err(|_| Failure::host("查询登记不可用"))?
        .get(&request_id)
    {
        control.cancel();
    }
    Ok(())
}
