import { z } from 'zod';
import type { ModelConnection, ModelKind } from '../../../packages/plugin-sdk/index.js';
import { detectRuntimeFlavor, platformStorage, type StreamCompletionRequest } from '../../core/platform-bridge';
import { resolveMvuConnection } from '../../compatibility/mvu-connection';
import { getSchemaValues } from '../../registry/schema-registry';
import { effectiveContextLimit } from '../../pipeline/context-budget';
import { enqueuePersistentOperation } from '../../store/persistence';
import { createReactiveStore } from '../../store/reactive-store';
import { PluginApiError } from './errors';
import { imageProtocol, isNovelAiV5, isNovelAiV5Medium, supportsGroupReferences, workflow } from './image-protocol';
import { profileFor } from './image-backend-profile';
import { LUMINA_PLUGIN_ID } from './lumina-profile';

const key = 'native_plugin_model_connections';
export interface Connection extends ModelConnection { contextWindow?: number; baseUrl: string; apiKey: string; source: string; workflowText?:string; slotOverrides?:Record<string,[string,string]>; preservePng?:boolean; provider?: StreamCompletionRequest['provider']; headers?: Record<string, string> }
const modelKind = z.enum(['chat', 'image', 'speech', 'embedding']);
const customSchema = z.strictObject({ label: z.string().trim().min(1).max(80), model: z.string().trim().min(1).max(300),
    backendCapabilities:z.strictObject({promptStyle:z.enum(['tag','natural']).optional(), backendProfile:z.enum(['nai45','nai5','nai5-medium','gpt-image','gemini-image','krea2','workflow-tag','workflow-natural']).optional()}).optional(),
    baseUrl: z.url(), apiKey: z.string().max(4000), kind: modelKind, providerKind:z.enum(['openai','moss','gemini','novelai','comfyui','webui']).optional(), maxRefImages:z.number().int().min(1).max(8).optional(), supportsComboRef:z.boolean().optional(), preservePng:z.boolean().optional(), workflowText:z.string().max(512000).optional(),slotOverrides:z.partialRecord(z.enum(['prompt','negativePrompt','seed','width','height','charRef','styleRef']),z.tuple([z.string(),z.string()])).optional() });
export type ConnectionInput = z.infer<typeof customSchema>;
type Policy = Pick<ConnectionInput,'backendCapabilities'|'maxRefImages'|'supportsComboRef'>;
type Policies = { preferred?: string; nsfwPreferred?: string; byId: Record<string,Policy> };
const policyKey = 'lumina_connection_policies_v1';
export const connectionStore = createReactiveStore<{ items: Connection[]; policies: Policies }>(() => ({ items: [], policies:{byId:{}} }));
let loading: Promise<void> | undefined;
export function loadConnections() {
    return loading ??= Promise.all([platformStorage.loadSnapshot<Connection[]>(key, []), platformStorage.loadSnapshot<Policies>(policyKey,{byId:{}})]).then(async ([rows, existing]) => {
        const policies = {...existing, byId:{...existing.byId}};
        const items = rows.map(row => {
            if (!['backendCapabilities','maxRefImages','supportsComboRef'].some(field=>Object.hasOwn(row,field))) return row;
            const {backendCapabilities,maxRefImages,supportsComboRef,...clean} = row;
            policies.byId[row.id] ??= {backendCapabilities,maxRefImages,supportsComboRef};
            return clean;
        });
        if (items.some((item,index)=>item!==rows[index])) await platformStorage.saveSnapshots({[key]:items,[policyKey]:policies},false);
        connectionStore.setState({items,policies});
    }).catch(error => { loading = undefined; throw error; });
}
export function saveDirectorPolicy(id:string, patch:Policy, preferred=false) {
    return enqueuePersistentOperation(async()=>{
        await loadConnections();
        const state=connectionStore.getState();
        if (!state.items.some(item=>item.id===id && item.kinds.includes('image'))) throw Error('图片连接已移除');
        const valid=customSchema.pick({backendCapabilities:true,maxRefImages:true,supportsComboRef:true}).parse(patch);
        const policies={...state.policies,...(preferred && {preferred:id}),byId:{...state.policies.byId,[id]:{...state.policies.byId[id],...valid}}};
        await platformStorage.saveSnapshots({[policyKey]:policies},false); connectionStore.setState({policies});
    });
}
export function saveDirectorNsfwConnection(id:string|null) {
    return enqueuePersistentOperation(async()=>{
        await loadConnections();
        const state=connectionStore.getState();
        if (id!==null && !state.items.some(item=>item.id===id && item.kinds.includes('image'))) throw Error('图片连接已移除');
        const policies={...state.policies,nsfwPreferred:id??undefined};
        await platformStorage.saveSnapshots({[policyKey]:policies},false); connectionStore.setState({policies});
    });
}
export function httpEndpoint(value: string) {
    let url: URL;
    try { url = new URL(value); } catch { throw new PluginApiError('INVALID_ARGUMENT', '请填写有效的 HTTP(S) 地址'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new PluginApiError('INVALID_ARGUMENT', '地址必须是 HTTP(S)，且不能包含登录信息');
    return url;
}
function novelAiV5Capabilities(model: string): NonNullable<ModelConnection['imageCapabilities']> {
    const capabilities: NonNullable<ModelConnection['imageCapabilities']> = ['aspectRatio', 'characterReference', 'seed', 'spatialActors'];
    if (!isNovelAiV5Medium(model)) capabilities.push('negativePrompt', 'styleReference');
    return capabilities;
}
export const connectionSummary = ({ id, label, model, kinds, providerKind, imageCapabilities, backendCapabilities, workflowProfiles, maxRefImages, supportsComboRef, baseUrl }: Connection,inferProfile=true): ModelConnection => {
    const protocol = kinds.includes('image') ? imageProtocol(providerKind ?? 'openai', model, URL.canParse(baseUrl) ? new URL(baseUrl).hostname : '') : undefined;
    const summary: ModelConnection = { id, label, model, kinds, providerKind:protocol ?? providerKind, backendCapabilities, workflowProfiles, maxRefImages,
        supportsComboRef: !!supportsComboRef && !!protocol && supportsGroupReferences(protocol),
        imageCapabilities: protocol === 'novelai' && isNovelAiV5(model) ? novelAiV5Capabilities(model)
            : protocol === 'moss' ? imageCapabilities?.filter(capability => capability !== 'characterReference' && capability !== 'styleReference') : imageCapabilities,
    };
    const profile = inferProfile && profileFor(summary);
    if (profile) summary.backendCapabilities = { ...backendCapabilities, backendProfile: profile };
    return summary;
};
export function saveConnection(input: ConnectionInput, id?: string) {
    return enqueuePersistentOperation(async () => {
        await loadConnections();
        const { kind, ...config } = customSchema.parse(input);
        httpEndpoint(config.baseUrl);
        const entry: Connection = { ...config, id: id ?? crypto.randomUUID(), kinds: [kind], source: 'openai' };
        if(kind==='image') {
            entry.providerKind ??= 'openai';
            if (entry.providerKind === 'novelai' && isNovelAiV5(entry.model)) {
                entry.imageCapabilities = novelAiV5Capabilities(entry.model);
            } else {
                entry.imageCapabilities = entry.providerKind === 'moss'
                    ? ['aspectRatio', 'negativePrompt', 'seed']
                    : ['aspectRatio', 'characterReference', 'styleReference'];
                if (['novelai', 'webui', 'comfyui'].includes(entry.providerKind)) entry.imageCapabilities.push('negativePrompt', 'seed');
                if (entry.providerKind === 'novelai') entry.imageCapabilities.push('spatialActors');
            }
            if(entry.providerKind==='comfyui') { const {graph,slots}=workflow(config.workflowText ?? '');for(const [slot,edge] of Object.entries(config.slotOverrides ?? {})){if(!edge || !Object.hasOwn(graph[edge[0]]?.inputs ?? {},edge[1]))throw new Error('无效的工作流槽位');slots[slot]=edge;}entry.workflowProfiles=[{id:'default',label:entry.label,slots:Object.keys(slots)}];entry.imageCapabilities.push('workflowSlots'); }
        }
        const items = [...connectionStore.getState().items.filter(item => item.id !== entry.id), entry];
        const {backendCapabilities,maxRefImages,supportsComboRef,...clean}=entry;
        items[items.length-1]=clean;
        const policies=connectionStore.getState().policies;
        const next=backendCapabilities!==undefined || maxRefImages!==undefined || supportsComboRef!==undefined ? {...policies,byId:{...policies.byId,[entry.id]:{backendCapabilities,maxRefImages,supportsComboRef}}} : policies;
        await platformStorage.saveSnapshots({ [key]: items,[policyKey]:next }, false); connectionStore.setState({ items,policies:next });
    });
}
export function removeConnection(id: string) {
    return enqueuePersistentOperation(async () => {
        await loadConnections();
        const items = connectionStore.getState().items.filter(c => c.id !== id);
        const prev=connectionStore.getState().policies, byId={...prev.byId}; delete byId[id];
        const policies={preferred:prev.preferred===id?undefined:prev.preferred,nsfwPreferred:prev.nsfwPreferred===id?undefined:prev.nsfwPreferred,byId};
        await platformStorage.saveSnapshots({ [key]: items,[policyKey]:policies }, false); connectionStore.setState({ items,policies });
    });
}
const fromMvu = (id: string, label: string, settings: Record<string, unknown>): Connection | undefined => {
    try {
        const { api, provider } = resolveMvuConnection(settings);
        if (!api.model || !api.apiurl && !provider) return;
        return { id, label, model: api.model, kinds: ['chat'], baseUrl: api.apiurl ?? '', apiKey: api.key ?? '', source: api.source ?? 'openai', provider, headers: api.custom_include_headers };
    } catch { return; }
};
async function availableConnections(): Promise<Connection[]> {
    await loadConnections();
    const s = getSchemaValues(), value = (key: string) => String(s[key] ?? '').trim();
    const items = [...connectionStore.getState().items];
    if (value('api.custom_url') && value('api.model')) items.push({ id: 'current-chat', label: '当前聊天连接', model: value('api.model'), kinds: ['chat'],
        contextWindow: effectiveContextLimit(s), baseUrl: value('api.custom_url'), apiKey: value('api.key'), source: value('api.chat_completion_source') || 'openai' });
    if (value('vectors.url') && value('vectors.model')) items.push({ id: 'worldbook-embedding', label: '世界书嵌入连接', model: value('vectors.model'), kinds: ['embedding'],
        baseUrl: value('vectors.url'), apiKey: value('vectors.key'), source: 'openai' });
    const live = fromMvu('current-mvu', '当前 MVU 连接', s); if (live) items.push(live);
    try {
        const profiles = JSON.parse(value('mvu.profiles') || '[]') as { 名称: string }[];
        for (const p of profiles) {
            const item = fromMvu(`mvu:${p.名称}`, p.名称, { ...s, 'mvu.profile': p.名称 });
            if (item) items.push(item);
        }
    } catch { /* Incomplete settings do not remove the other connections. */ }
    const flavor = await detectRuntimeFlavor();
    return items.filter(item => flavor === 'local-gateway' || flavor==='tauri-native' && !item.provider && ['makersuite','gemini','anthropic','claude','openai-responses'].includes(item.source) || !item.provider && !['claude', 'anthropic', 'makersuite', 'gemini', 'vertexai', 'openai-responses'].includes(item.source));
}
function effective(connection:Connection,pluginId?:string):Connection {return pluginId===LUMINA_PLUGIN_ID ? {...connection,...connectionStore.getState().policies.byId[connection.id]} : connection;}
export async function connectionChoices(inferProfile=true,pluginId?:string) {
    const available=await availableConnections();
    const {preferred,nsfwPreferred}=connectionStore.getState().policies;
    const items=available.map(connection=>{
        const summary=connectionSummary(effective(connection,pluginId),inferProfile);
        return pluginId===LUMINA_PLUGIN_ID && connection.id===nsfwPreferred?{...summary,nsfwPreferred:true}:summary;
    });
    return pluginId===LUMINA_PLUGIN_ID ? items.sort((left,right)=>Number(right.id===preferred)-Number(left.id===preferred)) : items;
}
export async function authorizedConnection(id: string, kind: ModelKind, grants: string[],pluginId?:string) {
    if (!grants.includes(id)) throw new PluginApiError('PERMISSION_DENIED', '请在插件权限中选择允许使用的模型连接');
    const connection = (await availableConnections()).find(item => item.id === id && item.kinds.includes(kind));
    if (!connection) throw new PluginApiError('UNAVAILABLE', '这条模型连接不可用或不支持此任务');
    return effective(connection,pluginId);
}
