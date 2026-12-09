# 插件里的 TriviumDB

Windows 客户端在 Tauri 进程中运行 TriviumDB 0.9.4。插件通过 QuickJS 的 `api.tdb` 调用嵌入式 Rust 内核。先检查 `(await api.host.capabilities()).features.includes('tdb.embedded')`。可用的读写接口、命令名和检索参数都有 TypeScript 声明。[SDK 类型](../packages/plugin-sdk/trivium.d.ts)

## 创建一个数据库

在清单中添加下面两个字段。物理文件由宿主按插件 ID、签名公钥指纹和逻辑库名隔离。首次在有写权限的阶段调用时建库，之后可跨调用、重启和同签名升级复用。只读阶段首次访问一个尚未创建的库会返回内核错误。

```json
{
  "permissions": ["tdb.read", "tdb.write"],
  "databases": [{ "name": "memory", "dimension": 2, "dtype": "f32" }]
}
```

`dtype` 支持 `f32`、`f16`、`u64`。每个库可通过 `options` 配置存储模式、访问模式、同步方式、索引加载、缓存、内存和 TQL 行数预算。内存配置使用字节。多个库可以声明相同的 `options.runtime` 以共享该签名身份下的资源预算。

## TQL

下面的代码可以放在插件命令的处理函数里。带参查询使用内核绑定器。内核 0.9.4 对读语句支持预编译参数，对 TQL 写入接受完整语句。需要写入外部输入时，使用 `insert`、`updatePayload` 或事务的结构化参数。

```ts
const database = 'memory';
await api.tdb.mutate({ database, query: 'CREATE (a {name: "阿青"}), (b {name: "月港"}), (a)-[:visited]->(b)' });
const prepared = await api.tdb.prepare({
    database, query: 'MATCH (a)-[:visited]->(b) WHERE a.name == $who RETURN b.name AS place',
});
const { rows } = await api.tdb.executePrepared({ prepared, parameters: { who: '阿青' } });
// rows 中每一行都按投影列名取值，例如 rows[0].place。
```

`query`、`prepare` 和 `mutate` 使用原文调用引擎。图模式、向量和文本检索、认知查询阶段以及 `EXPLAIN`、`EXPLAIN ANALYZE` 沿用当前内核语法。查询返回 `columns`、`rows` 和 `rowCount`，写入返回 `affected` 和十进制字符串数组 `createdIds`。预编译描述符可重复使用，宿主缓存最近的编译结果。

可安装示例在工作区菜单提供查询和写入两个动作，写入目标为示例插件自己的数据库。[查询台源码](../examples/plugins/trivium-tql)

## 协议入口

`api.tdb.request({ database, protocol, command })` 接受 JSON 对象。每条命令通过 `operation` 选定。协议字段名与大小写按下表使用。

| protocol | 能力与请求示例 |
| --- | --- |
| `console` | Console v1 全部 16 条命令，覆盖节点、边、路径、子图、向量、属性索引、批量导入、事务、带修订检查的幂等事务和状态。例 `{ operation: 'getNodes', ids: ['1'], withRevision: true }`。 |
| `documents` | 解析、摄取、分批上传和发布、修订检查、文档向量及混合检索、上下文与引用。例 `{ operation: 'get', document_id: '1' }`。 |
| `namedGraphs` | 创建、编辑、删除、列举、作用域查询和遍历命名图。例 `{ operation: 'list' }`。 |
| `quiver` | 配置、检索、I/O 统计、关闭和清理临时资源。例 `{ operation: 'stats' }`。 |
| `pelorus` | 构建、配置、单条与批量双曲向量检索。例 `{ operation: 'build' }`。向量需满足引擎所选度量的约束。 |
| `core` | 增删改查、指定 ID 写入、条件更新、原子删除及事务、图遍历和聚类、精确与批量检索、混合召回和重排、索引、运行时统计、快照、迁移与生命周期。各操作的必填字段见 `TriviumCoreCommand`。 |

```ts
await api.tdb.request({ database, protocol: 'core', command: {
    operation: 'upsertWithId', id: '9007199254740993', vector: [0.5, 0], payload: { area: '港口' },
} });
const hits = await api.tdb.request({ database, protocol: 'core', command: {
    operation: 'searchHybrid', vector: [0.5, 0], text: '月港',
    config: { topK: 8, enableTextHybridSearch: true, enableAdvancedPipeline: true },
} });
```

从 Node SDK 移植时，`batchInsertWithIds` 对应 `core.batchInsert` 中带 `id` 的记录，`querySubgraph` 可带方向和遍历预算。属性索引的创建、删除统一使用 Console 的 `manageIndex`。查询台的 `executePrepared`、`close` 分别对应绑定执行和释放实例。

为文本召回使用 `indexText`、`indexKeyword` 与 `buildTextIndex`，或一次 `rebuildTextIndex`。向量和索引文档通过节点 ID 关联。节点 ID 和二进制向量分量宜使用十进制字符串。任意 payload 或 TQL 绑定参数需要精确保留 64 位整数字面量时，使用 `requestRaw({ database, protocol, commandJson })`，输入和返回值都是原始 JSON 文本。普通 JavaScript 的 `JSON.parse` 会将数值转换为浮点数。

`console` 自动包装请求并提取响应的 `data`。已有的 Console RPC 客户端可调用 `consoleRaw({ database, requestJson, consoleOptions })` 传输完整的 v1 封套。Console 会执行自己的请求、操作数和响应预算。所有通道共用宿主插件的消息和阶段预算，大结果应使用 LIMIT、分页或分批上传。

## 权限、取消和生命周期

- 同一签名插件的所有数据库共用 16 份、256 MiB 的快照上限；按磁盘实际占用核算，重启不会重置。`core.listSnapshots` 返回当前库的快照 ID 数组，`core.deleteSnapshot` 用其中的 `snapshotId` 删除一份（需要写权限）。不会自动删除旧备份。恢复与迁移只接受可写的目标库。
- 宿主限制单个数据库的内存预算（最多 128 MiB）、TQL 查询行数（最多 2048）以及发往界面的单条数据库响应或钩子消息（最多 640 KiB UTF-8）。清单可以收紧但不能取消这些上限。请分页读取；超限若发生在写入完成后，不能当成事务回滚后直接重试。

- 生成及路由读取阶段可调用只读操作。通过原始 JSON 发起的写操作也会在 Rust 端检查。具有 `tdb.write` 授权的命令、已保存回复、剧情变更、服务、后台作业和媒体动作可写。
- 可给请求指定 `requestId` 和 `timeoutMs`。另一个插件调用上下文可以通过 `api.tdb.cancel({ requestId })` 取消同一签名身份的活动请求，取消可写上下文的请求需要写权限。宿主也会在插件调用终止时通知内核。取消为协作式，已经提交的写入仍然有效。失败时 `PluginApiError.tdb` 包含原始内核错误代码、详情和内核提供的写入结果。
- `createSnapshot`、`verifySnapshot` 采用逻辑快照名。`restoreSnapshot` 与 `migrate` 的目标是同一清单内尚未创建的库。迁移使用目标声明的维度。请求 `close` 释放文件租约，下次调用按清单重新打开。
- 六阶段检索回调在插件定义的 `tdbHooks` 中导出，通过 `core.setHook` 的 `name` 和 `stages` 安装，`clearHook` 移除。回调同步处理数值或命中数组，返回 `null` 沿用默认结果。回调在独立 QuickJS 调用中执行，无法重入正在检索的数据库。原生 FFI 扩展另需用户授予 `tdb.nativeHook`。宿主维护者将受信任 DLL 安装到可执行文件旁的 `trivium-hooks/<name>.dll`，插件经 `core.loadFfiHook` 按名称选用。

```ts
const tdbHooks = { relevant: {
    onPostSearch(hits: readonly TriviumHit[]) { return hits.filter(hit => hit.score > 0); },
} };
// 用 definePlugin({ tdbHooks, ... }) 导出，然后在允许写入的阶段注册。
await api.tdb.request({ database, protocol: 'core', command: {
    operation: 'setHook', name: 'relevant', stages: ['onPostSearch'],
} });
```
