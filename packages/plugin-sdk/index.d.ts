import type { CharacterVisualEntry, ImageProviderKind, ImageCapability, ImageModelRequest, JobContext, JobScheduleInput, ReplyCheckpoint, MediaAction, MediaRef, StoryParticipant } from './director.js';
export * from './director.js';
import type { TriviumApi, TriviumDatabase, TriviumFailure, TriviumHook } from './trivium.js';
export * from './trivium.js';
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonMap = Record<string, Json>;
export interface MediaLabel { id:string; name:string; image?:MediaRef }
export interface MediaLabelRow { key:string; labels:MediaLabel[] }
export interface MediaLabelInput {
    catalog:{name:string;aliases:readonly string[]}[]; routeValues:JsonMap;participants?:{id:string;name:string;role:StoryParticipant['role']}[];
    items:{key:string;slotId:string;mediaId:string;values:JsonMap;attachment:Json|null;continuation?:Json}[];
}
export type Immutable<T, Depth extends 0[] = []> = Depth['length'] extends 6 ? T
    : T extends object ? { readonly [K in keyof T]: Immutable<T[K], [...Depth, 0]> } : T;
export type Permission = 'story.read' | 'story.events' | 'storage.device' | 'storage.route' | 'storage.reply'
    | 'ui.panel' | 'composer.draft' | 'generation.contribute' | 'resources.read'
    | 'story.history' | 'story.variables' | 'story.edit' | 'story.navigate' | 'assets.read' | 'assets.write'
    | 'generation.pipeline' | 'generation.tools' | 'models.use' | 'network.request' | 'media.manage'
    | 'tdb.read' | 'tdb.write' | 'tdb.nativeHook' | 'index.manage' | 'services.provide' | 'services.call' | 'ui.surface' | 'ui.stage' | 'ui.export' | 'jobs.run';
export type StoryEvent = 'story.replySaved' | 'story.routeChanged' | 'story.changed' | 'story.replyCheckpoint';
export type PluginErrorCode = 'PERMISSION_DENIED' | 'STALE_ROUTE' | 'STALE_REPLY' | 'STORY_BUSY' | 'PLUGIN_INACTIVE'
    | 'STORAGE_CONFLICT' | 'INVALID_ARGUMENT' | 'QUOTA_EXCEEDED' | 'HOST_ERROR' | 'NOT_FOUND' | 'VERSION_CONFLICT'
    | 'UNAVAILABLE' | 'CANCELLED' | 'TIMEOUT' | 'NETWORK_ERROR' | 'SERVICE_VERSION' | 'EXPIRED';
export interface PluginApiError extends Error { readonly name: 'PluginApiError'; readonly code: PluginErrorCode; readonly tdb?: TriviumFailure }
export type StorageScope = 'device' | 'route' | 'reply';
export type MessageRole = 'assistant' | 'user' | 'system';
export type SettingValue = string | number | boolean;
export type Settings = Record<string, SettingValue>;
export interface SettingField {
    id: string; label: string; description?: string; type: 'text' | 'number' | 'boolean' | 'select'; default: SettingValue;
    min?: number; max?: number; options?: { value: string; label: string }[];
}
export interface CommandDeclaration {
    id: string; label: string; location: 'composer' | 'message' | 'workspace'; role?: MessageRole; latestOnly?: boolean;
    surface?: 'dialog' | 'sidebar' | 'fullscreen';
    replyMediaLabel?: string;
}
export interface PluginManifest {
    /** Story page only; up to two actions, each targeting a workspace command or a studio tab. Omit to keep the default studio entry. */
    headerActions?: {icon:'film'|'aperture'|'book'|'settings'; title:string; ariaLabel?:string; tab?:'floor'|'archive'|'filmstrip'|'settings'; command?:string}[];
    filmStudio?: {title:string;imprint:string;floor:string;archive:string;combos:string;wardrobe?:string;export:string;binding:string;prompt:string;connectionSettings:string[];appearanceSettings:string[]};
    mediaLabels?: boolean;
    replyAttachment?: { tag:string; version:number; modeSetting:string; modeValue:string; enabledSetting?:string };
    personaImage?: { label: string };
    referenceIndex?: { commands: string[]; version: number; partitionSetting?: string };
    $schema?: string;
    manifestVersion: 1; id: string; name: string; publisher: string; description?: string;
    version: string; hostApi: string; storageVersion: number; permissions: Permission[];
    entrypoints: { main: string; migrate?: string; attachment?:string }; resources?: string[];
    commands?: CommandDeclaration[]; events?: StoryEvent[]; generation?: boolean; settings?: SettingField[];
    pipeline?: ('beforeScan' | 'afterScan' | 'memoryRecall')[];
    /** 为指定集合选择宿主全文索引，可通过 host.capabilities 查询可用性。 */
    indexes?: { collection: string; backend: 'triviumdb-bm25' }[];
    databases?: TriviumDatabase[];
    macros?: string[];
    tools?: ToolDeclaration[];
    provides?: ServiceDeclaration[];
    consumes?: { id: string; range: string }[];
    /** Exact HTTP(S) origins. The user approves destinations independently of model connections. */
    origins?: string[];
}

/** An opaque reference to a version of a candidate in this chat. */
export interface MessageRef { messageId: string; swipeId: string; revision: string }
/** Legacy open-view reference. Use api.context.route for a persistent address. */
export interface StoryRef { chatId: string; routeId: string; revision: string; head: MessageRef | null }
export interface ReferenceIndexBatch {
    known: {name:string; aliases:readonly string[]}[]; speakers: string[]; settings: Settings;
    floors: {id:string; text:string; role:MessageRole; speaker:string}[];
}
export interface ReferenceFloorResult { id:string; matches:[string,string][]; scene:string }
export interface AttachmentContext {
    turn:string; day:string; settings:Settings; connections:ModelConnection[]; device:JsonMap; route:JsonMap;
    participants:StoryParticipant[]; sources:{characterId:string; people:string[]; characters?:CharacterVisualEntry[]; gallery:string[]};
    recentText:string; latestUserText:string; previousText:string; author:unknown[];
    prior:Json|null; recentAssistantFloors:number[]; availableMessages:MessageRef[];
}
export interface ReplyAttachmentProvider {
    prepare(input:AttachmentContext): {prefix:string; compact:string; dynamic:string; state:unknown};
    compile(input:{state:unknown; prose:string; json?:string; warning?:string; lengthLimited:boolean; floor:number; revision:string}):{value:unknown;continuation?:unknown;slots?:import('./director.js').ReplyMediaItem[];recover?:boolean};
}
export interface StoryMessage {
    ref: MessageRef; floor: number; role: MessageRole; speaker: string; text: string; truncated: boolean;
    summary?: string; createdAt: number; hidden: boolean; settled: boolean;
}
export interface StoryPage { messages: StoryMessage[]; nextBefore: number | null }
export interface StorageView { values: JsonMap; version: number }
export interface StoragePatch {
    set?: JsonMap; remove?: string[];
    upsert?: { key:string; entries:JsonMap[] };
    /** Reuse an ID to retry a recent patch safely. Otherwise the host supplies one for this invocation. */
    operationId?: string;
}
export interface StoryStorageTarget { route: RouteAddress; reply?: MessageRef }

export type PanelTheme = 'default' | 'darkroom' | 'editorial' | 'nocturne';
export type PanelActionIcon = 'sparkle' | 'film' | 'stage' | 'trash' | 'download' | 'refresh' | 'sliders';
export type PanelBlock = { type: 'text'; text: string } | { type: 'list'; items: string[] };
export interface SurfaceShot {
    subjects?: MediaLabel[];
    code:string; anchor:string; status:string; developing?:boolean; id?:string; archived?:string; raw?:string;
    references:{label:string; image?:MediaRef}[];
    actions:{id:string; label:string; values:Record<string,string>}[];
}
export type SurfaceBlock = PanelBlock | { type: 'table'; columns: string[]; rows: string[][] }
    | {type:'collection'; layout:'cards'|'grid'|'choices'; more?:{id:string;label:string}; items:{label:string;image?:MediaRef;badge?:string;accent?:boolean;caption?:string;field?:string;checked?:boolean;details?:{label:string;text:string}[];actions?:{id:string;label:string;values:Record<string,string>}[]}[]}
    | { type:'shot-list'; model:string; style:string; warnings:string[]; shots:SurfaceShot[] }
    | { type: 'media'; id: string; label: string; caption?: string; meta?: string; featured?: boolean }
    | { type: 'image-prompt'; id: string; archived?: string; expanded?: boolean }
    | { type: 'reference'; image?: MediaRef; label: string; caption?: string; actions?: { id: string; label: string; values: Record<string, string> }[] }
    | { type: 'notice'; text: string; tone?: 'info' | 'success' | 'warning' }
    | { type: 'badges'; items: { label: string; value?: string; tone?: 'default' | 'accent' | 'muted' }[] }
    | { type: 'filmstrip'; label?: string; items: { id: string; label: string; caption?: string; active?: boolean; actionId?: string; value?: string }[] };
export type PanelField = {
    id: string; label: string; type: 'text' | 'textarea' | 'checkbox' | 'select';
    initial?: string | boolean; required?: boolean; options?: { value: string; label: string }[];
    placeholder?: string; hint?: string; variant?: 'default' | 'chips' | 'aspect';
};
export interface Panel {
    title: string; theme?: PanelTheme; eyebrow?: string; subtitle?: string;
    blocks?: SurfaceBlock[]; fields?: PanelField[];
    actions?: { id: string; label: string; kind?: 'primary' | 'secondary' | 'danger' | 'ghost'; icon?: PanelActionIcon; upload?: 'image' }[];
    /** Passed back on the next action in this panel, never persisted by the host. */
    state?: Json;
    /** HTML and CSS from the signed package. Interact through forms and data-action buttons. */
    layout?: { html: string; css?: string };
    task?: { id: string; onFinished?: string };
}
export interface CommandInput {
    id: string; target?: MessageRef; action?: { id: string; values: Record<string, string | boolean>; state?: Json };
    media?: { slotId: string; id: string };
    reading?: MessageRef;
}
/** Emitted for the active candidate after a successful local turn is saved. */
export interface ReplySaved { id: string; reply: MessageRef; kind: 'normal' | 'regenerate' }
/** Emitted on an active route change after startup, including opening a saved chat. This is read-only. */
export interface RouteChanged { id: string; previous: StoryRef | null; current: StoryRef }
export interface GenerationInput { id: string; kind: 'normal' | 'regenerate'; maxTokens: number }
export interface PromptContribution { text: string }

export interface RouteAddress { chatId: string; routeId: string }
export interface RouteInfo extends RouteAddress {
    head: MessageRef; depth: number; label: string; active: boolean; checkpoint: boolean;
}
export interface RouteVersion extends RouteInfo { revision: string }
export interface ChatInfo { id: string; characterId: string; messageCount: number; label?: string }
export interface StoryTreeRow { reply: MessageRef; parent: MessageRef | null; floor: number; role: MessageRole; label: string; routes: string[] }
export interface Page<T> { items: T[]; next: string | null }
export interface RouteQuery { route: RouteAddress; revision?: string; cursor?: string; limit?: number }
export interface StoryStateQuery extends Pick<RouteQuery, 'route' | 'revision'> {
    at?: MessageRef; scope: 'chat' | 'message' | 'runtime'; path?: (string | number)[];
}
export interface StoryStateValue { version: RouteVersion; at: MessageRef; value: Json }
export interface StoryChange {
    id: string; at: number; origin: 'local' | 'sync'; kind: 'story.changed' | 'story.replySaved' | 'assets.changed';
    chatId?: string; route?: RouteAddress; reply?: MessageRef; generation?: 'normal' | 'regenerate'; deleted?: boolean;
}
export interface ChangePage { items: StoryChange[]; cursor: string; more: boolean; reset: boolean }
export interface JsonEdit { op: 'set' | 'remove'; path: (string | number)[]; value?: Json }
export type StoryEdit = { type: 'fork'; at: MessageRef; label?: string }
    | { type: 'message'; target: MessageRef; text: string }
    | { type: 'variables'; scope: 'chat' | 'message' | 'mvu'; edits: JsonEdit[]; target?: MessageRef }
    | { type: 'append'; role: MessageRole; text: string };
export interface StoryEditRequest { route: RouteAddress; expectedRevision: string; operationId: string; edits: StoryEdit[] }
export interface AssetRef { kind: 'character' | 'worldbook' | 'preset'; id: string; revision: string }
export interface AssetInfo extends AssetRef { name: string }
export interface AssetDocument extends AssetInfo { document: Json }
export interface WorldbookEntryRecord { uid: string | number; label: string; enabled: boolean; content: string; keys: string[]; document: JsonMap | null }
export type AssetEdit = { type: 'patch'; asset: AssetRef; edits: JsonEdit[] }
    | { type: 'entry.put'; asset: AssetRef; uid: string | number; document: JsonMap }
    | { type: 'entry.remove'; asset: AssetRef; uid: string | number };
export interface AssetEditRequest { operationId: string; edits: AssetEdit[] }
export interface EditPreview { token: string; changes: { target: string; before: string; after: string }[]; forks?: boolean }
export interface EditReceipt { operationId: string; undo: string; route?: RouteVersion; assets?: AssetInfo[] }

export interface PromptInjection {
    text: string; role?: MessageRole; position?: 'beforePrompt' | 'afterHistory' | 'atDepth' | 'scanOnly'; depth?: number; scan?: boolean;
}
export interface WorldActivation { book: string; uid: string | number; label: string; reason?: string; matchedKeys: string[] }
export type HistoryEdit = { type: 'omit'; from: MessageRef; through?: MessageRef }
    | { type: 'replace'; from: MessageRef; through?: MessageRef; text: string; role?: MessageRole };
export interface PromptStageInput extends GenerationInput {
    stage: 'beforeScan' | 'afterScan'; route: RouteAddress; history: { first: MessageRef | null; last: MessageRef | null; count: number };
    activations?: WorldActivation[]; activationCount?: number;
}
export interface BeforeScanResult { injections?: PromptInjection[]; macros?: Record<string, string> }
export interface MemoryRecallInput { route: RouteAddress; query: string; beforeFloor: number; maxEntries: number; maxChars: number; maxTokens: number }
export interface MemoryRecallCandidate { target: MessageRef; start: number; length: number }
export type MemoryRecallApi = Pick<ReadonlyPluginApi,'hostApi' | 'settings'> & { readonly story: Pick<PluginApi['story'],'readMessages' | 'getMessage'> };
export type MemoryRecallProvider = (api: MemoryRecallApi, input: Immutable<MemoryRecallInput>) => Awaitable<MemoryRecallCandidate[] | void>;
export interface AfterScanResult { history?: HistoryEdit[]; injections?: Omit<PromptInjection, 'scan'>[] }
export interface ToolDeclaration { id: string; description: string; parameters: JsonMap }
export interface ToolInput { id: string; args: JsonMap; generationId: string }
export interface ServiceDeclaration { id: string; version: string; methods: string[] }
export interface ServiceInfo extends ServiceDeclaration { plugin: string }
export interface ServiceInput { id: string; method: string; args: Json; caller: string }
/** Share only the outputs this caller should be able to read (and cancel, for tasks). */
export interface ServiceOutput { value: Json; tasks?: string[]; media?: string[] }

export type ModelKind = 'chat' | 'image' | 'speech' | 'embedding';
export interface DirectorBackendCapabilities { backendProfile?: 'nai45' | 'nai5' | 'nai5-medium' | 'gpt-image' | 'gemini-image' | 'krea2' | 'workflow-tag' | 'workflow-natural'; promptStyle?: 'tag' | 'natural' }
export interface ModelConnection { id: string; label: string; model: string; kinds: ModelKind[]; providerKind?: ImageProviderKind | 'chat' | 'embedding' | 'speech'; imageCapabilities?: ImageCapability[]; backendCapabilities?: DirectorBackendCapabilities; maxRefImages?: number; supportsComboRef?: boolean; workflowProfiles?: { id: string; label: string; slots: string[] }[]; nsfwPreferred?: boolean }
export type ModelRequest = { connection: string } & (
    { kind: 'chat'; messages: { role: MessageRole; content: string }[]; maxTokens?: number; temperature?: number; stream?: boolean; schema?: JsonMap; cacheKey?: string }
    | ImageModelRequest
    | { kind: 'speech'; text: string; voice: string }
    | { kind: 'embedding'; texts: string[] });
export interface MediaHandle { id: string; mime: string; size: number; name: string }
export type TaskResult = { kind: 'chat'; text: string; reasoning: string } | { kind: 'image' | 'speech' | 'download'; media: MediaHandle; seed?: number }
    | { kind: 'embedding'; count: number; dimensions: number; vectors?: number[][] };
export interface TaskView { id: string; state: 'queued' | 'running' | 'done' | 'cancelled' | 'failed'; cursor: number; delta: string; reasoning: string;
    progress?: number; result?: TaskResult; error?: { code: PluginErrorCode; message: string } }
export interface IndexDocument { id: string; text: string; value?: Json; vector?: number[] }
export interface IndexHit { id: string; excerpt: string; score: number; value?: Json }
export interface OutboundRequest { url: string; method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; headers?: Record<string, string>; body?: Json }
export interface OutboundResponse { status: number; contentType: string; text: string }
export interface HostCapabilities {
    api: string; platform: 'web' | 'android' | 'desktop'; transport: 'browser' | 'gateway' | 'native';
    permissions: Permission[]; features: string[];
}

export interface PluginApi {
    readonly hostApi: string;
    readonly context: Immutable<{ story: StoryRef | null; target?: MessageRef; route: RouteAddress | null }>;
    readonly settings: Immutable<Settings>;
    readonly story: {
        /** Current route only; needs story.read. Time is the latest recorded anchor, not a live clock. */
        memory?(options?: { offset?: number; limit?: number }): Promise<Immutable<{
            storyTime: string | null; asOfFloor: number | null; contextLimit: number; estimatedUsed: number; remaining: number;
            chapters: { fromFloor: number; toFloor: number; storyTime: string; location: string; participants: string[]; summary: string }[]; nextOffset: number | null;
        }>>;
        replyAttachment?(target:MessageRef):Promise<Json|null>;
        latestContinuation?():Promise<Json|null>;
        participants(): Promise<Immutable<StoryParticipant[]>>;
        visualSources(options?: {includeCardImages?:boolean}): Promise<Immutable<{ characterId: string; layoutMode: 'tipsy-bubble' | 'novel-reader' | 'adv-galgame' | 'im-messenger'; people: string[]; profiles: Record<string, string>; gallery: string[]; cardImages?: Extract<MediaRef,{source:'card.asset'}>[]; characters?: CharacterVisualEntry[]; worldContext?: string; inferredStyle?: string }>>;
        referenceIndex?(input:{known:{name:string;aliases:readonly string[]}[];speakers:string[];cutoff:number;reset:boolean}):Promise<{rows:[string,{label:string;floor:number;context:string}][];pending:boolean}>;
        inlinePlan?(ref: MessageRef): Promise<import('./lumina-plan').LuminaPlan | null>;
        /** Newest page by default, ordered oldest first within a page. Use nextBefore on this snapshot to page further. */
        readMessages(options?: { before?: number; limit?: number }): Promise<Immutable<StoryPage>>;
        getMessage(ref: MessageRef): Promise<Immutable<StoryMessage> | null>;
        listChats(options?: { characterId?: string; cursor?: string; limit?: number }): Promise<Immutable<Page<ChatInfo>>>;
        listRoutes(options: { chatId: string; cursor?: string; limit?: number }): Promise<Immutable<Page<RouteInfo>>>;
        tree(options: { chatId: string; cursor?: string; limit?: number }): Promise<Immutable<Page<StoryTreeRow>>>;
        version(route: RouteAddress): Promise<Immutable<RouteVersion>>;
        readPage(options: RouteQuery): Promise<Immutable<Page<StoryMessage> & { version: RouteVersion }>>;
        readText(options: { route: RouteAddress; target: MessageRef; offset?: number; length?: number }): Promise<Immutable<{ text: string; next: number | null }>>;
        search(options: RouteQuery & { query: string }): Promise<Immutable<Page<StoryMessage> & { version: RouteVersion }>>;
        state(options: StoryStateQuery): Promise<Immutable<StoryStateValue>>;
        /** Device-local cursor. reset means rebuild from snapshots; sync never emits replySaved. */
        changes(options?: { cursor?: string; limit?: number }): Promise<Immutable<ChangePage>>;
        preview(request: StoryEditRequest): Promise<Immutable<EditPreview>>;
        /** Commit and undo require the exact previously seen version. Idempotency is scoped to the plugin. */
        commit(token: string): Promise<Immutable<EditReceipt>>;
        undo(token: string): Promise<Immutable<EditReceipt>>;
        open(route: RouteAddress): Promise<void>;
    };
    readonly storage: {
        read(scope: StorageScope): Promise<Immutable<StorageView>>;
        /** Route writes refer to the active head. Reply writes refer to the target candidate.
         * Writes are staged and become durable together after the handler succeeds. */
        patch(scope: StorageScope, patch: StoragePatch): Promise<void>;
        /** Commit a device-only patch against a fresh version, without staging it with the handler's story writes. */
        patchDevice?(input: { expectedVersion: number; patch: StoragePatch }): Promise<Immutable<StorageView>>;
        readAt(target: StoryStorageTarget): Promise<Immutable<StorageView>>;
        patchAt(input: StoryStorageTarget & { expectedVersion: number; patch: StoragePatch }): Promise<Immutable<StorageView>>;
    };
    readonly ui: {
        export(input: { title: string; pages: { text: string; mediaId?: string }[] } | {title:string;route:RouteAddress}): Promise<void>;
        /** Replaces the input draft; never sends it. Available from a user command. */
        replaceDraft(text: string): Promise<void>;
    };
    readonly resources: { readText(path: string): Promise<string> };
    readonly assets: {
        list(options: { kind: AssetRef['kind']; cursor?: string; limit?: number }): Promise<Immutable<Page<AssetInfo>>>;
        get(options: { kind: AssetRef['kind']; id: string; path?: (string | number)[] }): Promise<Immutable<AssetDocument>>;
        entries(options: { id: string; revision?: string; cursor?: string; limit?: number }): Promise<Immutable<Page<WorldbookEntryRecord>>>;
        entry(options: { id: string; uid: string | number; revision?: string; path?: (string | number)[] }): Promise<Immutable<Json>>;
        preview(request: AssetEditRequest): Promise<Immutable<EditPreview>>;
        commit(token: string): Promise<Immutable<EditReceipt>>;
        undo(token: string): Promise<Immutable<EditReceipt>>;
    };
    readonly host: { capabilities(): Promise<Immutable<HostCapabilities>> };
    readonly models: { connections(): Promise<Immutable<ModelConnection[]>>; start(input: ModelRequest): Promise<string>; checkImageReference?(ref: import('./director').MediaRef): Promise<boolean> };
    /** Available when the host advertises `media.background.v1`. Finished results are imported into reply media by the host. */
    readonly backgroundMedia?: {
        submit(input: BackgroundMediaBatch): Promise<Immutable<{ jobs: string[] }>>;
        /** Wait for a phase change, up to 1500 ms. An acknowledged job can include its imported media handle. */
        read(input: { jobId: string; after?: BackgroundMediaPhase; waitMs?: number }): Promise<Immutable<BackgroundMediaStatus | null>>;
        list(input: { route: RouteAddress; reply: MessageRef }): Promise<Immutable<{jobId:string;phase:BackgroundMediaPhase;slotId:string}[]>>;
        cancel(jobId: string): Promise<void>;
    };
    readonly tasks: {
        await(id: string): Promise<Immutable<TaskView>>;
        read(options: { id: string; after?: number; waitMs?: number }): Promise<Immutable<TaskView>>;
        /** Read a finished embedding task in input order, including when vectors do not fit in TaskView. */
        embeddings(options: { id: string; offset?: number; limit?: number }): Promise<Immutable<{ vectors: number[][]; next: number | null }>>;
        cancel(id: string): Promise<void>;
    };
    readonly network: { request(input: OutboundRequest): Promise<Immutable<OutboundResponse>>; download(input: OutboundRequest & { name?: string }): Promise<string> };
    readonly media: {
        imagePrompt?(id: string): Promise<Immutable<import('./director.js').ImagePromptReceipt> | null>;
        reclaim(): Promise<Immutable<{removed:number}>>;
        stats(): Promise<Immutable<{ bytes: number; items: number; totalLimit: number; maxItems: number }>>;
        list(options?: { cursor?: string; limit?: number }): Promise<Immutable<Page<MediaHandle>>>;
        put(input: { mime: string; name: string; base64: string }): Promise<Immutable<MediaHandle>>;
        remove(id: string): Promise<void>;
        read(input: { id: string; offset?: number; length?: number }): Promise<Immutable<{ base64: string; next: number | null }>>;
    };
    readonly tdb: TriviumApi;
    readonly index: {
        put(input: { collection: string; documents: IndexDocument[] }): Promise<void>;
        remove(input: { collection: string; ids: string[] }): Promise<void>;
        search(input: { collection: string; text?: string; vector?: number[]; limit?: number }): Promise<Immutable<IndexHit[]>>;
    };
    readonly services: {
        list(): Promise<Immutable<ServiceInfo[]>>;
        call(input: { id: string; method: string; args: Json }): Promise<Immutable<Json>>;
    };
    readonly log: (message: string) => Promise<void>;
    readonly jobs: { schedule(input: JobScheduleInput): Promise<string>; awaitReply(): Promise<Immutable<ReplySaved>> };
    readonly replyMedia: { developing(item: Pick<import('./director.js').ReplyMediaItem, 'slotId' | 'label' | 'aspectRatio' | 'anchor' | 'palette' | 'presentation'> & Partial<Pick<import('./director.js').ReplyMediaItem, 'subtitle' | 'commandId' | 'actions' | 'status' | 'takes' | 'activeTake' | 'group'>>): Promise<void> };
}
export type BackgroundMediaPhase = 'queued' | 'running' | 'ready' | 'failed' | 'cancelled' | 'interrupted' | 'acknowledged';
export interface BackgroundMediaStatus { jobId: string; phase: BackgroundMediaPhase; outcome?: 'ready' | 'failed' | 'cancelled' | 'interrupted'; media?: MediaHandle }
export interface BackgroundMediaBatch {
    parallel?: 1 | 2;
    /** Up to 64 jobs. `jobId` must stay stable for the same plugin, route and reply revision. */
    jobs: { jobId: string; request: ImageModelRequest; route: RouteAddress; reply: MessageRef;
        slot: Omit<import('./director.js').ReplyMediaItem, 'status' | 'revision' | 'takes' | 'activeTake'>;
        resultRow?: { key: string; fields: JsonMap }; onSaved?: JsonMap; expectedModel?: string }[];
}

export type ReadonlyPluginApi = Pick<PluginApi, 'host' | 'hostApi' | 'context' | 'settings' | 'resources' | 'log'> & {
    readonly storage: Pick<PluginApi['storage'], 'read' | 'readAt'>;
    readonly story: Omit<PluginApi['story'], 'preview' | 'commit' | 'undo' | 'open'>;
    readonly assets: Pick<PluginApi['assets'], 'list' | 'get' | 'entries' | 'entry'>;
    readonly tdb: Omit<TriviumApi, 'mutate'>;
    readonly index: Pick<PluginApi['index'], 'search'>;
};
type Awaitable<T> = T | Promise<T>;
type EventPluginApi = Omit<PluginApi, 'ui' | 'story'> & { readonly story: Omit<PluginApi['story'], 'open'> };
export interface PluginDefinition {
    personaImage?(input: Immutable<{ persona: { id: string; name: string }; values: JsonMap; mediaId?: string }>): Awaitable<{ mediaId: string | null } | { patch: StoragePatch }>;
    indexReferences?(input: Immutable<ReferenceIndexBatch>): Awaitable<ReferenceFloorResult[]>;
    mediaLabels?(input: MediaLabelInput): Awaitable<MediaLabelRow[]>;
    tdbHooks?: Record<string, TriviumHook>;
    onJob?: (api: EventPluginApi, job: Immutable<JobContext>) => Awaitable<void>;
    onMediaAction?: (api: EventPluginApi, event: Immutable<MediaAction>) => Awaitable<void>;
    onReplyCheckpoint?: (api: Omit<EventPluginApi, 'tdb'> & Pick<ReadonlyPluginApi, 'tdb'>, event: Immutable<ReplyCheckpoint>) => Awaitable<void>;
    commands?: Record<string, (api: PluginApi, input: Immutable<CommandInput>) => Awaitable<Panel | void>>;
    onReplySaved?: (api: EventPluginApi, event: Immutable<ReplySaved>) => Awaitable<void>;
    onRouteChanged?: (api: ReadonlyPluginApi, event: Immutable<RouteChanged>) => Awaitable<void>;
    contribute?: (api: ReadonlyPluginApi, input: Immutable<GenerationInput>) => Awaitable<PromptContribution | void>;
    beforeScan?: (api: ReadonlyPluginApi, input: Immutable<PromptStageInput>) => Awaitable<BeforeScanResult | void>;
    memoryRecall?: MemoryRecallProvider;
    afterScan?: (api: ReadonlyPluginApi, input: Immutable<PromptStageInput>) => Awaitable<AfterScanResult | void>;
    /** Notification only. Call story.changes with your stored cursor to catch up. */
    onStoryChange?: (api: EventPluginApi, input: Immutable<{ cursor: string }>) => Awaitable<void>;
    tools?: Record<string, (api: ReadonlyPluginApi, input: Immutable<ToolInput>) => Awaitable<Json>>;
    services?: Record<string, Record<string, (api: Omit<EventPluginApi, 'services'>, input: Immutable<ServiceInput>) => Awaitable<ServiceOutput>>>;
}
export interface MigrationInput {
    scope: StorageScope; fromVersion: number; toVersion: number; values: JsonMap;
    /** Present for a device migration. Obsolete fields can be renamed here. */
    settings?: Settings;
}
export interface MigrationResult { values: JsonMap; settings?: Settings }
export function definePlugin<T extends PluginDefinition>(definition: T): T;
export function defineMigration(migrate: (input: Immutable<MigrationInput>) => Awaitable<MigrationResult>): typeof migrate;
export function isPluginApiError(error: unknown): error is PluginApiError;
