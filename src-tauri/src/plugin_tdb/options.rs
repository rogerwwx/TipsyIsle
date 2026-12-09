use super::*;
use triviumdb::{
    database::config::{AccessMode, MissingIndexPolicy, RowOverflowPolicy, StorageMode},
    storage::wal::SyncMode,
    ResourceLimits, ResourceRuntime,
};

pub(super) fn config(declaration: &Declaration, writable: bool) -> Result<Config> {
    let v = &declaration.options;
    let mut c = Config {
        dim: declaration.dimension,
        load_text_index: true,
        ..Config::default()
    };
    if let Some(mode) = v.get("storageMode") {
        c.storage_mode = match mode.as_str() {
            Some("mmap") => StorageMode::Mmap,
            Some("rom") => StorageMode::Rom,
            _ => return Err(invalid("无效的存储模式")),
        };
    }
    if let Some(mode) = v.get("syncMode") {
        c.sync_mode = match mode.as_str() {
            Some("full") => SyncMode::Full,
            Some("normal") => SyncMode::Normal,
            Some("off") => SyncMode::Off,
            _ => return Err(invalid("无效的同步模式")),
        };
    }
    c.access_mode = match v["accessMode"].as_str() {
        Some("immutable") => AccessMode::Immutable,
        Some("readOnly") => AccessMode::ReadOnly,
        Some("readWrite") | None if writable => AccessMode::ReadWrite,
        Some("readWrite") | None => AccessMode::ReadOnly,
        _ => return Err(invalid("无效的访问模式")),
    };
    if let Some(mode) = v.get("missingIndexPolicy") {
        c.missing_index_policy = match mode.as_str() {
            Some("fallback") => MissingIndexPolicy::Fallback,
            Some("buildInMemory") => MissingIndexPolicy::BuildInMemory,
            Some("error") => MissingIndexPolicy::Error,
            _ => return Err(invalid("无效的缺失索引处理方式")),
        };
    }
    if let Some(mode) = v.get("rowOverflow") {
        c.row_overflow = match mode.as_str() {
            Some("throw") => RowOverflowPolicy::Throw,
            Some("break") => RowOverflowPolicy::Break,
            _ => return Err(invalid("无效的结果行溢出策略")),
        };
    }
    if let Some(x) = opt(v, "loadTextIndex")? {
        c.load_text_index = x;
    }
    if let Some(x) = opt(v, "autoBuildQuiver")? {
        c.auto_build_quiver = x;
    }
    if let Some(x) = opt(v, "payloadCacheBytes")? {
        c.payload_cache_bytes = x;
    }
    if let Some(x) = opt(v, "payloadCacheEntryBytes")? {
        c.payload_cache_entry_bytes = x;
    }
    c.memory_limit = budget::memory(opt(v, "memoryLimit")?.unwrap_or_default());
    c.max_query_rows = Some(budget::ceiling(
        opt(v, "maxQueryRows")?.unwrap_or_default(),
        budget::ROWS,
    ));
    c.expected_nodes = opt(v, "expectedNodes")?;
    Ok(c)
}
pub(super) type Runtimes = Mutex<HashMap<(PathBuf, String), (Value, ResourceRuntime)>>;
pub(super) fn runtime(
    owner: &Path,
    declaration: &Declaration,
    runtimes: &Runtimes,
) -> Result<Option<ResourceRuntime>> {
    let Some(v) = declaration.options.get("runtime") else {
        return Ok(None);
    };
    let key = (owner.to_owned(), field(v, "name")?);
    let mut map = lock(runtimes)?;
    if let Some((options, runtime)) = map.get(&key) {
        return if options == v {
            Ok(Some(runtime.clone()))
        } else {
            Err(invalid("同名资源运行时的配置不一致"))
        };
    }
    let runtime = ResourceRuntime::new(ResourceLimits {
        memory_limit: opt(v, "memoryLimit")?.unwrap_or_default(),
        maintenance_memory_limit: opt(v, "maintenanceMemoryLimit")?.unwrap_or_default(),
        max_threads: opt(v, "maxThreads")?.unwrap_or_default(),
        max_active_tasks: opt(v, "maxActiveTasks")?.unwrap_or_default(),
    })?;
    map.insert(key, (v.clone(), runtime.clone()));
    Ok(Some(runtime))
}
