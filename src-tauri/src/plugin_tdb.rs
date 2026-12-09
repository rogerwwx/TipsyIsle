//! 为签名插件提供进程内数据库，每个逻辑库独占文件组和实例锁。
mod budget;
mod core;
mod hooks;
mod options;
mod search;
mod snapshots;
#[cfg(test)]
mod tests;
mod tql;

use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};
use tauri::State;
use triviumdb::{
    database::config::Config,
    query::tql_executor::QueryControl,
    sdk::{self, RequestContext},
    ConsoleOptions, ConsoleSession, Database, Result, TriviumError, VectorType,
};

fn invalid(message: impl Into<String>) -> TriviumError {
    TriviumError::InvalidInput(message.into())
}
fn field<T: DeserializeOwned>(value: &Value, name: &str) -> Result<T> {
    let raw = value
        .get(name)
        .ok_or_else(|| invalid(format!("缺少字段 {name}")))?;
    serde_json::from_value(raw.clone()).map_err(|e| invalid(format!("字段 {name} 无效：{e}")))
}
fn opt<T: DeserializeOwned>(value: &Value, name: &str) -> Result<Option<T>> {
    value.get(name).map(|_| field(value, name)).transpose()
}
fn lock<T>(value: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    value.lock().map_err(|_| invalid("数据库实例锁不可用"))
}
fn hash(name: &str) -> String {
    format!("{:x}", Sha256::digest(name.as_bytes()))
}
fn path_str(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| invalid("数据库路径无效"))
}
fn ids(values: Vec<u64>) -> Vec<String> {
    values.iter().map(ToString::to_string).collect()
}
fn permission() -> TriviumError {
    TriviumError::ReadOnlyViolation {
        operation: "plugin_request",
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Dtype {
    #[default]
    F32,
    F16,
    U64,
}
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub(crate) struct Declaration {
    name: String,
    dimension: usize,
    #[serde(default)]
    dtype: Dtype,
    #[serde(default)]
    options: Value,
}
#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Protocol {
    ConsoleEnvelope,
    Console,
    Documents,
    NamedGraphs,
    Quiver,
    Pelorus,
    Core,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Job {
    owner: String,
    declaration: Declaration,
    protocol: Protocol,
    writable: bool,
    #[serde(default)]
    native_hook: bool,
    command_json: String,
    #[serde(default)]
    console_options: Option<ConsoleOptions>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    destinations: Vec<Declaration>,
}
enum Engine {
    F32(Database<f32>),
    F16(Database<half::f16>),
    U64(Database<u64>),
}
struct Instance {
    declaration: Declaration,
    engine: Engine,
    active_hook: hooks::Active,
    ffi_active: bool,
    reader: bool,
    plan: tql::PlanCache,
}
type Slot = Arc<Mutex<Option<Instance>>>;
pub(crate) struct Databases {
    root: PathBuf,
    runtimes: options::Runtimes,
    replies: hooks::Replies,
    slots: Mutex<HashMap<PathBuf, Slot>>,
    requests: Mutex<HashMap<(String, String), (QueryControl, bool)>>,
}

fn read_only(protocol: Protocol, op: &str) -> bool {
    match protocol {
        Protocol::Console | Protocol::ConsoleEnvelope => matches!(
            op,
            "info"
                | "query"
                | "getNodes"
                | "search"
                | "subgraph"
                | "edges"
                | "path"
                | "indexes"
                | "transactionStatus"
        ),
        Protocol::Documents => matches!(
            op,
            "parse"
                | "upload_status"
                | "list_uploads"
                | "get"
                | "search"
                | "search_vector"
                | "search_hybrid"
                | "context"
                | "resolve"
        ),
        Protocol::NamedGraphs => matches!(op, "get" | "list" | "scope" | "traverse"),
        Protocol::Quiver => matches!(op, "search" | "stats"),
        Protocol::Pelorus => matches!(op, "search" | "search_batch"),
        Protocol::Core => core::is_read(op),
    }
}
impl Databases {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            runtimes: Default::default(),
            replies: Default::default(),
            slots: Mutex::default(),
            requests: Mutex::default(),
        }
    }
    fn slot(&self, directory: &Path) -> Result<Slot> {
        Ok(lock(&self.slots)?
            .entry(directory.into())
            .or_default()
            .clone())
    }
    fn run(
        &self,
        job: Job,
        request_id: &str,
        control: QueryControl,
        callback: Option<hooks::Callback>,
    ) -> Result<String> {
        if job.command_json.len() > budget::PACKET {
            return Err(invalid("插件数据库请求过大"));
        }
        let cmd: Value = serde_json::from_str(&job.command_json)
            .map_err(|e| invalid(format!("请求 JSON 无效：{e}")))?;
        let operation = if job.protocol == Protocol::ConsoleEnvelope {
            &cmd["command"]
        } else {
            &cmd
        };
        let op = operation["operation"]
            .as_str()
            .ok_or_else(|| invalid("请求缺少 operation"))?;
        let write = !read_only(job.protocol, op)
            || (job.protocol == Protocol::Core && cmd["config"]["enableRefractoryFatigue"] == true);
        if job.protocol == Protocol::Core && op == "loadFfiHook" && !job.native_hook {
            return Err(permission());
        }
        if write
            && (!job.writable
                || matches!(
                    job.declaration.options["accessMode"].as_str(),
                    Some("readOnly" | "immutable")
                ) && !matches!(op, "close" | "closeTimeout" | "requestShutdown"))
        {
            return Err(permission());
        }
        let context = RequestContext::new(request_id, control.clone(), write)?;
        let owner = self.root.join(hash(&job.owner));
        let directory = owner.join(hash(&job.declaration.name));
        let slot = self.slot(&directory)?;
        let mut slot = lock(&slot)?;
        control.check()?;
        // 关闭后的槽位保留同一把锁，防止并发打开第二个写实例。
        let config = options::config(&job.declaration, job.writable)?;
        let reader = config.access_mode != triviumdb::database::config::AccessMode::ReadWrite;
        if slot
            .as_ref()
            .is_some_and(|db| db.declaration != job.declaration || (db.reader && !reader))
        {
            // 重新取得文件租约并让内核检查持久化格式和维度。
            *slot = None;
        }
        if slot.is_none() {
            let path = directory.join("database.tdb");
            if !reader {
                std::fs::create_dir_all(&directory)?;
            }
            let runtime = options::runtime(&owner, &job.declaration, &self.runtimes)?;
            let path = path_str(&path)?;
            macro_rules! open {
                ($kind:ident) => {
                    Engine::$kind(match runtime {
                        Some(runtime) => Database::open_with_runtime(path, config, runtime)?,
                        None => Database::open_with_config(path, config)?,
                    })
                };
            }
            let engine = match job.declaration.dtype {
                Dtype::F32 => open!(F32),
                Dtype::F16 => open!(F16),
                Dtype::U64 => open!(U64),
            };
            *slot = Some(Instance {
                declaration: job.declaration.clone(),
                engine,
                reader,
                plan: None,
                ffi_active: false,
                active_hook: Default::default(),
            });
        }
        let instance = slot.as_mut().ok_or_else(|| invalid("数据库未打开"))?;
        if instance.ffi_active && !job.native_hook {
            match &mut instance.engine {
                Engine::F32(db) => db.clear_hook(),
                Engine::F16(db) => db.clear_hook(),
                Engine::U64(db) => db.clear_hook(),
            }
            instance.ffi_active = false;
        }
        *lock(&instance.active_hook)? = callback;

        let plan = &mut instance.plan;
        let mut call = Call {
            job: &job,
            cmd: &cmd,
            op,
            id: request_id,
            control: &control,
            directory: &directory,
            store: self,
            owner: &owner,
            plan,
            active: &instance.active_hook,
        };
        let result = context.run(|| match &mut instance.engine {
            Engine::F32(db) => call.dispatch(db),
            Engine::F16(db) => call.dispatch(db),
            Engine::U64(db) => call.dispatch(db),
        });
        *lock(&instance.active_hook)? = None;
        if result.is_ok() && job.protocol == Protocol::Core {
            match op {
                "loadFfiHook" => instance.ffi_active = true,
                "setHook" | "clearHook" => instance.ffi_active = false,
                _ => {}
            }
        }
        if job.protocol == Protocol::Core
            && result
                .as_ref()
                .is_ok_and(|res| op == "close" || (op == "closeTimeout" && res == "true"))
        {
            *slot = None;
        }
        result.and_then(|raw| {
            if raw.len() <= budget::PACKET {
                Ok(raw)
            } else {
                Err(budget::oversized(write))
            }
        })
    }
}
struct Call<'a> {
    job: &'a Job,
    cmd: &'a Value,
    op: &'a str,
    id: &'a str,
    control: &'a QueryControl,
    directory: &'a Path,
    store: &'a Databases,
    owner: &'a Path,
    plan: &'a mut tql::PlanCache,
    active: &'a hooks::Active,
}
impl Call<'_> {
    fn dispatch<T: VectorType + Serialize + DeserializeOwned>(
        &mut self,
        db: &mut Database<T>,
    ) -> Result<String> {
        let (job, cmd, op, id, control, directory, store, owner, plan, active) = (
            self.job,
            self.cmd,
            self.op,
            self.id,
            self.control,
            self.directory,
            self.store,
            self.owner,
            &mut *self.plan,
            self.active,
        );
        let raw = &job.command_json;
        match job.protocol {
            Protocol::Console | Protocol::ConsoleEnvelope => {
                let mut options = job.console_options.clone().unwrap_or(ConsoleOptions {
                    read_only: false,
                    ..ConsoleOptions::default()
                });
                options.read_only |= !job.writable;
                options.max_response_bytes = options.max_response_bytes.min(budget::PACKET);
                let session = ConsoleSession::new(options)?;
                if job.protocol == Protocol::ConsoleEnvelope {
                    return db.console_request(&session, raw);
                }
                let envelope = json!({"version":1,"requestId":id,"command":cmd});
                let response = db.console_request(&session, &envelope.to_string())?;
                let value: Value =
                    serde_json::from_str(&response).map_err(|_| invalid("无效的控制台响应"))?;
                Ok(value["data"].to_string())
            }
            Protocol::Documents => sdk::documents::request(db, raw),
            Protocol::NamedGraphs => sdk::named_graphs::request(db, raw),
            Protocol::Quiver => sdk::quiver::request(db, raw),
            Protocol::Pelorus => sdk::pelorus::request(db, raw),
            Protocol::Core => {
                let snapshot = || -> Result<PathBuf> {
                    Ok(owner
                        .join("snapshots")
                        .join(hash(&job.declaration.name))
                        .join(hash(&field::<String>(cmd, "snapshot")?)))
                };
                let value = match op {
                    "setHook" => {
                        db.set_hook(hooks::GuestHook::new(cmd, active.clone())?)?;
                        Value::Null
                    }
                    "loadFfiHook" => {
                        db.set_hook(hooks::native(&field::<String>(cmd, "name")?)?)?;
                        Value::Null
                    }
                    "clearHook" => {
                        db.clear_hook();
                        Value::Null
                    }
                    "createSnapshot" => snapshots::create(
                        owner,
                        directory,
                        &snapshot()?,
                        db,
                        &field::<String>(cmd, "generationId")?,
                    )?,
                    "listSnapshots" => json!(snapshots::list(owner, &job.declaration.name)?),
                    "deleteSnapshot" => {
                        snapshots::delete(
                            owner,
                            &job.declaration.name,
                            &field::<String>(cmd, "snapshotId")?,
                        )?;
                        Value::Null
                    }
                    "verifySnapshot" => json!(triviumdb::storage::snapshot::verify_snapshot(
                        path_str(&snapshot()?)?
                    )?),
                    "restoreSnapshot" | "migrate" => {
                        let name: String = field(cmd, "destination")?;
                        let declaration = job
                            .destinations
                            .iter()
                            .find(|d| d.name == name && d.dtype == job.declaration.dtype)
                            .ok_or_else(|| invalid("目标库须在清单中声明且向量类型相同"))?;
                        if options::config(declaration, job.writable)?.access_mode
                            != triviumdb::database::config::AccessMode::ReadWrite
                        {
                            return Err(permission());
                        }
                        let dest = owner.join(hash(&name));
                        if dest == directory {
                            return Err(invalid("目标库必须与源库不同"));
                        }
                        let slot = store.slot(&dest)?;
                        let guard = slot.try_lock().map_err(|_| invalid("目标库正在使用"))?;
                        if guard.is_some() || dest.try_exists()? {
                            return Err(invalid("目标数据库已存在"));
                        }
                        if op == "restoreSnapshot" {
                            if declaration.dimension != job.declaration.dimension {
                                return Err(invalid("快照目标维度不一致"));
                            }
                            json!(triviumdb::storage::snapshot::restore_snapshot(
                                path_str(&snapshot()?)?,
                                path_str(&dest)?
                            )?)
                        } else {
                            let staging = owner.join(format!(".migrate-{}", hash(id)));
                            std::fs::create_dir(&staging)?;
                            let migrated = (|| -> Result<_> {
                                let (mut target, migrated_ids) = db.migrate_to(
                                    path_str(&staging.join("database.tdb"))?,
                                    declaration.dimension,
                                )?;
                                target.close()?;
                                drop(target);
                                std::fs::rename(&staging, &dest)?;
                                Ok(json!(ids(migrated_ids)))
                            })();
                            if migrated.is_err() {
                                let _ = std::fs::remove_dir_all(&staging);
                            }
                            migrated?
                        }
                    }
                    "query" | "mutate" | "prepare" => tql::execute(db, op, cmd, control, plan)?,
                    _ => core::execute(db, op, cmd)?,
                };
                budget::encode(&value, !core::is_read(op))
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn tipsy_tdb_request(
    job: Job,
    request_id: String,
    on_hook: tauri::ipc::Channel<Value>,
    state: State<'_, Arc<Databases>>,
) -> std::result::Result<String, Value> {
    let store = Arc::clone(state.inner());
    let error = |e: TriviumError| {
        let info = e.info();
        let mut remaining = budget::PACKET;
        if budget::charge(&info, &mut remaining).is_ok() {
            json!(info)
        } else {
            json!({"schema_version":1,"code":"TDB_DIAGNOSTIC_TOO_LARGE","message":"数据库错误详情超过传输上限，操作结果未知","details":{}})
        }
    };
    let control = RequestContext::with_timeout(
        &request_id,
        std::time::Duration::from_millis(job.timeout_ms.unwrap_or(0)),
        false,
    )
    .map_err(error)?
    .control()
    .clone();
    let key = (job.owner.clone(), request_id.clone());
    {
        let mut requests = lock(&store.requests).map_err(error)?;
        if requests.contains_key(&key) {
            return Err(error(invalid("请求标识重复")));
        }
        requests.insert(key.clone(), (control.clone(), job.writable));
    }
    let id = request_id.clone();
    let callback = hooks::channel(
        format!("{}-{}", hash(&job.owner), id),
        control.clone(),
        on_hook,
        store.replies.clone(),
    );
    let result =
        tauri::async_runtime::spawn_blocking(move || store.run(job, &id, control, Some(callback)))
            .await;
    lock(&state.requests).map_err(error)?.remove(&key);
    result
        .map_err(|_| error(invalid("数据库工作线程中断")))?
        .map_err(error)
}

#[tauri::command]
pub(crate) fn tipsy_tdb_hook_answer(
    token: String,
    result: Value,
    state: State<'_, Arc<Databases>>,
) -> std::result::Result<(), Value> {
    if let Some(sender) = lock(&state.replies)
        .map_err(|e| json!(e.info()))?
        .remove(&token)
    {
        let _ = sender.try_send(result);
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn tipsy_tdb_cancel(
    owner: String,
    request_id: String,
    writable: bool,
    state: State<'_, Arc<Databases>>,
) -> std::result::Result<bool, Value> {
    if let Some((control, write_capable)) = lock(&state.requests)
        .map_err(|e| json!(e.info()))?
        .get(&(owner, request_id))
    {
        if *write_capable && !writable {
            return Err(json!(permission().info()));
        }
        control.cancel();
        return Ok(true);
    }
    Ok(false)
}
