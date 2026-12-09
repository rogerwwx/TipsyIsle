use super::*;
use std::{
    collections::BTreeSet,
    sync::mpsc,
    time::{Duration, Instant},
};
use tauri::ipc::Channel;
use triviumdb::{HookContext, SearchConfig, SearchHit, SearchHook};

pub(super) type Callback =
    Arc<dyn Fn(&str, &str, Value) -> std::result::Result<Value, String> + Send + Sync>;
pub(super) type Active = Arc<Mutex<Option<Callback>>>;
pub(super) type Replies = Arc<Mutex<HashMap<String, mpsc::SyncSender<Value>>>>;

pub(super) fn channel(
    request_id: String,
    control: QueryControl,
    channel: Channel<Value>,
    replies: Replies,
) -> Callback {
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    Arc::new(move |name, stage, value| {
        let token = format!(
            "{}-{}",
            request_id,
            SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        let (send, recv) = mpsc::sync_channel(1);
        replies
            .lock()
            .map_err(|_| "钩子响应登记不可用")?
            .insert(token.clone(), send);
        let result = (|| {
            let message = json!({"token":token,"name":name,"stage":stage,"value":value});
            let mut remaining = budget::PACKET;
            budget::charge(&message, &mut remaining).map_err(|e| e.to_string())?;
            channel
                .send(message)
                .map_err(|_| "插件钩子通道关闭".to_owned())?;
            let start = Instant::now();
            loop {
                control.check().map_err(|e| e.to_string())?;
                match recv.recv_timeout(Duration::from_millis(50)) {
                    Ok(v) => {
                        return if let Some(error) = v["error"].as_str() {
                            Err(error.to_owned())
                        } else {
                            v.get("value").cloned().ok_or_else(|| "钩子结果无效".into())
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout)
                        if start.elapsed() < Duration::from_secs(8) =>
                    {
                        continue
                    }
                    _ => return Err("等待插件检索钩子超时".into()),
                }
            }
        })();
        replies
            .lock()
            .map_err(|_| "钩子响应登记不可用")?
            .remove(&token);
        result
    })
}

pub(super) struct GuestHook {
    name: String,
    stages: BTreeSet<String>,
    active: Active,
}
impl GuestHook {
    pub(super) fn new(cmd: &Value, active: Active) -> Result<Self> {
        let stages: BTreeSet<String> = field(cmd, "stages")?;
        if stages.iter().any(|s| {
            !matches!(
                s.as_str(),
                "onPreSearch"
                    | "onCustomRecall"
                    | "onPostRecall"
                    | "onPreGraphExpand"
                    | "onRerank"
                    | "onPostSearch"
            )
        }) {
            return Err(invalid("未知的检索钩子阶段"));
        }
        Ok(Self {
            name: field(cmd, "name")?,
            stages,
            active,
        })
    }
    fn invoke<V>(
        &self,
        stage: &str,
        ctx: &mut HookContext,
        input: impl FnOnce() -> Value,
        decode: impl FnOnce(Value) -> Result<V>,
    ) -> Option<V> {
        if !self.stages.contains(stage) {
            return None;
        }
        let result = (|| {
            let callback = self
                .active
                .lock()
                .map_err(|_| "钩子上下文不可用")?
                .clone()
                .ok_or("当前请求缺少钩子通道")?;
            let result = callback(&self.name, stage, input())?;
            if result.is_null() {
                return Ok(None);
            }
            decode(result).map(Some).map_err(|e| e.to_string())
        })();
        match result {
            Ok(value) => value,
            Err(message) => {
                ctx.error = Some(message);
                None
            }
        }
    }
    fn hits(
        &self,
        stage: &str,
        ctx: &mut HookContext,
        input: impl FnOnce() -> Value,
    ) -> Option<Vec<SearchHit>> {
        self.invoke(stage, ctx, input, |result| {
            result
                .as_array()
                .ok_or_else(|| invalid("钩子必须返回命中数组"))?
                .iter()
                .map(|row| {
                    let id = core::parse_id(
                        row["id"]
                            .as_str()
                            .ok_or_else(|| invalid("钩子节点 ID 须为十进制字符串"))?,
                    )?;
                    let score: f32 = field(row, "score")?;
                    if id == 0 || !score.is_finite() {
                        return Err(invalid("钩子命中值无效"));
                    }
                    Ok(SearchHit {
                        id,
                        score,
                        payload: row["payload"].clone(),
                    })
                })
                .collect()
        })
    }
}
fn input(hits: &[SearchHit]) -> Value {
    json!(hits
        .iter()
        .map(|h| json!({"id":h.id.to_string(),"score":h.score,"payload":h.payload}))
        .collect::<Vec<_>>())
}
impl SearchHook for GuestHook {
    fn on_pre_search(&self, query: &mut Vec<f32>, _: &mut SearchConfig, ctx: &mut HookContext) {
        if let Some(v) = self.invoke(
            "onPreSearch",
            ctx,
            || json!(query),
            |v| search::vector::<f32>(&v),
        ) {
            *query = v;
        }
    }
    fn on_custom_recall(
        &self,
        query: &[f32],
        _: &SearchConfig,
        ctx: &mut HookContext,
    ) -> Option<Vec<SearchHit>> {
        self.hits("onCustomRecall", ctx, || json!(query))
    }
    fn on_post_recall(&self, rows: &mut Vec<SearchHit>, ctx: &mut HookContext) {
        if let Some(v) = self.hits("onPostRecall", ctx, || input(rows)) {
            *rows = v;
        }
    }
    fn on_pre_graph_expand(&self, rows: &mut Vec<SearchHit>, ctx: &mut HookContext) {
        if let Some(v) = self.hits("onPreGraphExpand", ctx, || input(rows)) {
            *rows = v;
        }
    }
    fn on_rerank(
        &self,
        rows: &mut Vec<SearchHit>,
        ctx: &mut HookContext,
    ) -> Option<Vec<SearchHit>> {
        self.hits("onRerank", ctx, || input(rows))
    }
    fn on_post_search(&self, rows: &mut Vec<SearchHit>, ctx: &mut HookContext) {
        if let Some(v) = self.hits("onPostSearch", ctx, || input(rows)) {
            *rows = v;
        }
    }
}

pub(super) fn native(name: &str) -> Result<triviumdb::FfiHook> {
    let executable = std::env::current_exe()?;
    let root = executable
        .parent()
        .ok_or_else(|| invalid("宿主程序目录无效"))?
        .join("trivium-hooks");
    native_in(&root, name)
}
pub(super) fn native_in(root: &Path, name: &str) -> Result<triviumdb::FfiHook> {
    if name.is_empty()
        || name.len() > 100
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err(invalid("原生钩子名称无效"));
    }
    let root = root.canonicalize()?;
    let path = root.join(format!("{name}.dll")).canonicalize()?;
    if path.parent() != Some(&root) {
        return Err(invalid("原生钩子超出宿主安装目录"));
    }
    triviumdb::FfiHook::load(path_str(&path)?)
}
