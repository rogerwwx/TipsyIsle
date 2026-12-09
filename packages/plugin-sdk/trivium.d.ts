import type { Json, JsonMap, Immutable } from './index.js';

export interface TriviumDatabase { name: string; dimension: number; dtype?: 'f32' | 'f16' | 'u64'; options?: TriviumOptions }
export interface TriviumOptions {
    syncMode?: 'full' | 'normal' | 'off'; storageMode?: 'mmap' | 'rom'; accessMode?: 'readWrite' | 'readOnly' | 'immutable';
    missingIndexPolicy?: 'fallback' | 'buildInMemory' | 'error'; rowOverflow?: 'throw' | 'break';
    autoBuildQuiver?: boolean; loadTextIndex?: boolean; expectedNodes?: number; maxQueryRows?: number;
    memoryLimit?: number; payloadCacheBytes?: number; payloadCacheEntryBytes?: number;
    runtime?: { name: string; memoryLimit?: number; maintenanceMemoryLimit?: number; maxThreads?: number; maxActiveTasks?: number };
}
export type TriviumProtocol = 'console' | 'documents' | 'namedGraphs' | 'quiver' | 'pelorus' | 'core';
export interface TriviumFailure { schema_version: number; code: string; message: string; details: Json; stage?: Json; target?: Json; write?: Json }
export interface TriviumRequestOptions { requestId?: string; timeoutMs?: number }
export interface TriviumConsoleOptions { readOnly?: boolean; features?: ('query' | 'vector' | 'graph' | 'indexes' | 'transactions' | 'import')[]; maxRequestBytes?: number; maxResponseBytes?: number; maxOperations?: number; queryTimeoutMs?: number }
export interface TriviumQuery extends TriviumRequestOptions { database: string; query: string; parameters?: Record<string, string | number | boolean | null> }
export interface TriviumHit { id: string; score: number; payload?: Json }
export interface TriviumHook {
    onPreSearch?(vector: readonly number[]): number[] | null;
    onCustomRecall?(vector: readonly number[]): TriviumHit[] | null;
    onPostRecall?(hits: readonly TriviumHit[]): TriviumHit[] | null;
    onPreGraphExpand?(hits: readonly TriviumHit[]): TriviumHit[] | null;
    onRerank?(hits: readonly TriviumHit[]): TriviumHit[] | null;
    onPostSearch?(hits: readonly TriviumHit[]): TriviumHit[] | null;
}
export interface TriviumPrepared { database: string; query: string; parameters: readonly string[]; columns: readonly string[] }
export interface TriviumRows { columns: string[]; rows: JsonMap[]; rowCount: number }
/** 字符串能完整表示 64 位节点 ID 和二进制向量分量。 */
export type TriviumId = string | number;
export type TriviumVector = number[] | string[];
export interface TriviumSearchConfig {
    topK?: number; recallK?: number; rerankK?: number; annRerankLimit?: number; expandDepth?: number; expandLabels?: string[];
    maxEdgesPerNode?: number; minEdgeWeight?: number; edgeDirection?: 'incoming' | 'outgoing' | 'both'; minScore?: number;
    teleportAlpha?: number; enableAdvancedPipeline?: boolean; enableSparseResidual?: boolean; fistaLambda?: number;
    fistaThreshold?: number; enableDpp?: boolean; dppQualityWeight?: number; enableRefractoryFatigue?: boolean;
    enableInverseInhibition?: boolean; lateralInhibitionThreshold?: number; forceBruteForce?: boolean;
    textBoost?: number; enableTextHybridSearch?: boolean; bm25K1?: number; bm25B?: number; payloadFilter?: JsonMap; diffusionBias?: number[];
}
export type TriviumCoreCommand =
    | { operation: 'query'; query: string; parameters?: TriviumQuery['parameters'] }
    | { operation: 'prepare' | 'mutate'; query: string }
    | { operation: 'insert'; vector: TriviumVector; payload: Json }
    | { operation: 'insertWithId' | 'upsertWithId'; id: TriviumId; vector: TriviumVector; payload: Json }
    | { operation: 'batchInsert'; records: { id?: TriviumId; vector: TriviumVector; payload: Json }[] }
    | { operation: 'commitTransaction'; operations: JsonMap[] }
    | { operation: 'updatePayload'; id: TriviumId; payload: Json }
    | { operation: 'patchPayload'; id: TriviumId; patch: Json }
    | { operation: 'compareAndSetPayloadField'; id: TriviumId; field: string; expected: Json; replacement: Json }
    | { operation: 'updateVector'; id: TriviumId; vector: TriviumVector }
    | { operation: 'get' | 'contains' | 'getPayload' | 'delete' | 'getEdges'; id: TriviumId }
    | { operation: 'validateDeleteSet' | 'deleteManyAtomic'; ids: TriviumId[] }
    | { operation: 'link' | 'upsertEdge'; source: TriviumId; target: TriviumId; label: string; weight: number; metadata?: Json }
    | { operation: 'updateEdge' | 'getEdge'; source: TriviumId; target: TriviumId; label: string; weight?: number; metadata?: Json }
    | { operation: 'unlink'; source: TriviumId; target: TriviumId; label?: string }
    | { operation: 'getIncomingEdges'; id: TriviumId; label?: string }
    | { operation: 'neighbors'; id: TriviumId; depth: number; labels?: string[] }
    | { operation: 'reachable' | 'reachableDetailed' | 'querySubgraph'; id: TriviumId; config?: JsonMap }
    | { operation: 'shortestPathBidirectional'; source: TriviumId; target: TriviumId; label?: string; config?: JsonMap }
    | { operation: 'shortestPath' | 'shortestPathDetailed'; source: TriviumId; target: TriviumId; maxDepth: number; label?: string }
    | { operation: 'edgePage'; id: TriviumId; direction: 'incoming' | 'outgoing' | 'both'; offset: number; limit: number; label?: string }
    | { operation: 'leidenCluster'; minCommunitySize: number; maxIterations?: number; withCentroids?: boolean }
    | { operation: 'search' | 'searchAdvanced' | 'searchIds' | 'searchExact'; vector: TriviumVector; config?: TriviumSearchConfig }
    | { operation: 'searchGraphFirst'; vector: TriviumVector; anchors: TriviumId[]; maxAnchorNodes: number; config?: TriviumSearchConfig }
    | { operation: 'searchBatch' | 'searchIdsBatch'; vectors: TriviumVector[]; parallelism?: number; config?: TriviumSearchConfig }
    | { operation: 'searchHybrid' | 'searchGrouped' | 'searchWithContext'; vector?: TriviumVector; text?: string; config?: TriviumSearchConfig; alpha?: number }
    | { operation: 'indexText'; id: TriviumId; text: string }
    | { operation: 'indexKeyword'; id: TriviumId; keyword: string }
    | { operation: 'rebuildTextIndex'; documents: { id: TriviumId; text: string; keywords?: string[] }[] }
    | { operation: 'indexedLookup'; equalities: JsonMap; maxResults: number }
    | { operation: 'substringLookup'; field: string; needle: string; maxResults: number }
    | { operation: 'buildQuiver'; m?: number; efConstruction?: number; alpha?: number }
    | { operation: 'enableQuiverCorrectedSm'; coefficients: [TriviumId, number][] }
    | { operation: 'setSyncMode'; mode: 'full' | 'normal' | 'off' }
    | { operation: 'setAutoBuildQuiver'; enabled: boolean }
    | { operation: 'setMemoryLimit'; bytes: number }
    | { operation: 'reserveNodes'; additional: number }
    | { operation: 'enableAutoCompaction'; intervalSecs: number }
    | { operation: 'setHook'; name: string; stages: (keyof TriviumHook)[] }
    | { operation: 'loadFfiHook'; name: string }
    | { operation: 'closeTimeout'; timeoutMs: number }
    | { operation: 'publishGenerationManifest'; generationId: string }
    | { operation: 'createSnapshot'; snapshot: string; generationId: string }
    | { operation: 'listSnapshots' }
    | { operation: 'deleteSnapshot'; snapshotId: string }
    | { operation: 'verifySnapshot'; snapshot: string }
    | { operation: 'restoreSnapshot'; snapshot: string; destination: string }
    | { operation: 'migrate'; destination: string }
    | { operation: 'allNodeIds' | 'nodeCount' | 'dim' | 'graphStats' | 'validateGraph' | 'repairGraphIndexes' | 'listUniqueIndexes' | 'indexInfo' | 'buildTextIndex' | 'storageInfo' | 'resourceStats' | 'instanceStats' | 'indexMemoryStats' | 'payloadMemoryStats' | 'storageWriteStats' | 'walStats' | 'estimatedMemory' | 'quiverStatus' | 'clearSearchState' | 'enableQuiverSmL2' | 'enableQuiverSmNativeL2' | 'flush' | 'compact' | 'disableAutoCompaction' | 'shutdownStatus' | 'requestShutdown' | 'close' | 'clearHook' };
export type TriviumCommand =
    | { protocol: 'core'; command: TriviumCoreCommand }
    | { protocol: 'console'; command: JsonMap & { operation: 'info' | 'query' | 'mutate' | 'getNodes' | 'search' | 'subgraph' | 'edges' | 'path' | 'indexes' | 'manageIndex' | 'buildQuiver' | 'transaction' | 'guardedTransaction' | 'transactionStatus' | 'importNodes' | 'importEdges' } }
    | { protocol: 'documents'; command: JsonMap & { operation: 'parse' | 'put_parsed' | 'ingest' | 'begin_upload' | 'append_upload' | 'upload_status' | 'list_uploads' | 'publish_upload' | 'abort_upload' | 'put' | 'get' | 'search' | 'search_vector' | 'search_hybrid' | 'context' | 'clear_index' | 'resolve' | 'delete' } }
    | { protocol: 'namedGraphs'; command: JsonMap & { operation: 'put' | 'edit' | 'get' | 'list' | 'scope' | 'traverse' | 'delete' } }
    | { protocol: 'quiver'; command: JsonMap & { operation: 'configure' | 'search' | 'stats' | 'close' | 'collect_temporary' } }
    | { protocol: 'pelorus'; command: JsonMap & { operation: 'build' | 'configure' | 'search' | 'search_batch' } };

export interface TriviumApi {
    executePrepared(input: { prepared: TriviumPrepared; parameters?: TriviumQuery['parameters'] } & TriviumRequestOptions): Promise<Immutable<TriviumRows>>;
    cancel(input: { requestId: string }): Promise<boolean>;
    consoleRaw(input: { database: string; requestJson: string; consoleOptions?: TriviumConsoleOptions } & TriviumRequestOptions): Promise<string>;
    /** 运行原生 TQL 读取语句，参数按名称绑定。 */
    query(input: TriviumQuery): Promise<Immutable<TriviumRows>>;
    mutate(input: Omit<TriviumQuery, 'parameters'>): Promise<Immutable<{ affected: number; createdIds: string[] }>>;
    prepare(input: Omit<TriviumQuery, 'parameters'>): Promise<Immutable<TriviumPrepared>>;
    /** Console 接受 command 对象，宿主负责协议封套。其他协议沿用各自的原生请求和响应。 */
    request(input: { database: string; consoleOptions?: TriviumConsoleOptions } & TriviumCommand & TriviumRequestOptions): Promise<Immutable<Json>>;
    /** 原始 JSON 文本通道保留 payload 中的 64 位整数字面量。 */
    requestRaw(input: { database: string; protocol: TriviumProtocol; commandJson: string; consoleOptions?: TriviumConsoleOptions } & TriviumRequestOptions): Promise<string>;
}
