import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { ModelConnection, ModelKind } from '../../../packages/plugin-sdk/index.js';
import { ModelNameInput } from '../../registry/ModelNameInput';
import { workspaceStore } from '../../store/workspace-store';
import { resourceChoices } from './asset-data';
import { workflow } from './image-protocol';
import { SettingHelpField } from './SettingHelpField';
import type { InstalledPlugin, PluginAccess } from './catalog';
import { connectionChoices, connectionStore, loadConnections, removeConnection, saveConnection, type ConnectionInput } from './connections';

export const kindLabels: Record<ModelKind, string> = { chat: '对话', image: '图片', speech: '语音', embedding: '文本嵌入' };
type Run = (run: () => Promise<void>) => void;
const blank: ConnectionInput = { label: '', model: '', baseUrl: '', apiKey: '', kind: 'chat' };

export function PluginConnections({ working, run }: { working: boolean; run: Run }) {
    const items = connectionStore.useStore(state => state.items);
    const [form, setForm] = useState<(ConnectionInput & { id?: string })>();
    useEffect(() => { void loadConnections().catch(() => {}); }, []);
    const change = (key: keyof ConnectionInput, value: string) => setForm(current => current && { ...current, [key]: value });
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (!form || working) return;
        const { id, ...input } = form;
        run(async () => { await saveConnection({ ...input, baseUrl: input.baseUrl.trim(), apiKey: input.apiKey.trim() }, id); setForm(undefined); });
    };
    let parsed:ReturnType<typeof workflow>|undefined; try{if(form?.workflowText)parsed=workflow(form.workflowText);}catch{ /* The JSON may still be in progress. */ }
    const modelCatalogConnection = useMemo(() => form ? {
        baseUrl: form.baseUrl,
        apiKey: form.apiKey,
        source: form.kind === 'image' && form.providerKind === 'gemini' ? 'makersuite' : 'openai',
    } : undefined, [form?.baseUrl, form?.apiKey, form?.kind, form?.providerKind]);
    return <div className="ttm-native-access">
        {items.map(item => <div className="ttm-native-connection" key={item.id}>
            <div><strong>{item.label}</strong><small>{item.kinds.map(kind => kindLabels[kind]).join('、')} · {item.model}</small></div>
            <div className="ttm-native-actions"><button type="button" className="ttm-btn-secondary" disabled={working}
                onClick={() => setForm({ id: item.id, label: item.label, model: item.model, kind: item.kinds[0], baseUrl: item.baseUrl, apiKey: item.apiKey,providerKind:item.providerKind as ConnectionInput['providerKind'],workflowText:item.workflowText,preservePng:item.preservePng,slotOverrides:item.slotOverrides,maxRefImages:item.maxRefImages,supportsComboRef:item.supportsComboRef,backendCapabilities:item.backendCapabilities })}>编辑</button>
                <button type="button" className="ttm-btn-ghost" disabled={working} onClick={() => run(async () => {
                    await removeConnection(item.id); if (form?.id === item.id) setForm(undefined);
                })}>删除</button></div>
        </div>)}
        {!form ? <button type="button" className="ttm-btn-secondary" disabled={working} onClick={() => setForm(blank)}>添加模型连接</button>
            : <form onSubmit={submit} className="ttm-native-connection-form" autoComplete="off">
                <label className="ttm-native-field"><span>连接名称</span><input className="ttm-native-input" maxLength={80} required value={form.label} onChange={e => change('label', e.currentTarget.value)} /></label>
                <label className="ttm-native-field"><span>任务类型</span><select className="ttm-select-input" value={form.kind} onChange={e => change('kind', e.currentTarget.value)}>
                    {Object.entries(kindLabels).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
                {form.kind==='image' && <><label className="ttm-native-field">生图协议<select className="ttm-select-input" value={form.providerKind??'openai'} onChange={event=>setForm({...form,providerKind:event.target.value as ConnectionInput['providerKind'],backendCapabilities:undefined})}>{Object.entries({openai:'OpenAI 兼容',moss:'MOSS-Image（OpenMOSS / 硅基流动等）',gemini:'Google Gemini',novelai:'NovelAI Diffusion',comfyui:'ComfyUI 工作流',webui:'SD WebUI / Forge'}).map(([key,title])=><option key={key} value={key}>{title}</option>)}</select></label>
                    {form.providerKind==='comfyui' && <><label>导入 API 工作流<input type="file" accept="application/json,.json" onChange={event=>{const file=event.target.files?.[0];if(file)run(async()=>{if(file.size>512000)throw new Error('工作流过大');change('workflowText',await file.text());});}} /></label><label>工作流 JSON<textarea value={form.workflowText??''} required maxLength={512000} onChange={event=>change('workflowText',event.target.value)}/></label>{parsed && <details><summary>检查和调整槽位</summary>{['prompt','negativePrompt','width','height','seed','charRef','styleRef'].map(slot=><label key={slot}>{slot}<select value={JSON.stringify(form.slotOverrides?.[slot]??parsed!.slots[slot]??null)} onChange={event=>{const overrides={...form.slotOverrides};if(event.target.value==='null')delete overrides[slot];else overrides[slot]=JSON.parse(event.target.value);setForm({...form,slotOverrides:overrides});}}><option value="null">自动识别</option>{Object.entries(parsed!.graph).flatMap(([key,node])=>Object.keys(node.inputs).filter(input=>!Array.isArray(node.inputs[input])).map(input=><option key={`${key}:${input}`} value={JSON.stringify([key,input])}>{key} · {node.class_type} · {input}</option>))}</select></label>)}</details>}</>}
                    {form.providerKind !== 'novelai' && <SettingHelpField label="联合导演模型补丁" description="通常保留自动识别。中转站使用别名时，可按实际模型手动选择；工作流请选择标签或自然语言。这只影响导演指引，不会修改发给服务商的模型 ID。"><select className="ttm-select-input" value={form.backendCapabilities?.backendProfile ?? form.backendCapabilities?.promptStyle ?? ''} onChange={event => {
                        const value = event.target.value;
                        const backendCapabilities = value === 'tag' || value === 'natural' ? {promptStyle:value} as const
                            : value === 'gpt-image' || value === 'gemini-image' ? {backendProfile:value} as const : undefined;
                        setForm({...form,backendCapabilities});
                    }}><option value="">自动识别</option>
                        {(form.providerKind ?? 'openai') === 'openai' && <option value="gpt-image">GPT Image（B.3）</option>}
                        {['openai','gemini'].includes(form.providerKind ?? 'openai') && <option value="gemini-image">Nano Banana / Gemini Image（B.4）</option>}
                        {form.providerKind !== 'gemini' && <><option value="tag">标签（SDXL / Illustrious）</option><option value="natural">自然语言（Flux / Seedream）</option></>}
                    </select></SettingHelpField>}
                    {['openai','gemini','novelai'].includes(form.providerKind ?? 'openai') && <>
                        <SettingHelpField label="联合导演参考图上限" description="填写这条连接一次请求能接收的参考图张数（1–8），不是画面人数。留空不启用按此上限选组合图；填写数值不会提高服务商的实际限制。"><input className="ttm-native-input" type="number" min={1} max={8} step={1} placeholder="未设置" value={form.maxRefImages ?? ''} onChange={event => setForm({...form, maxRefImages:event.target.value ? event.target.valueAsNumber : undefined})} /></SettingHelpField>
                        <SettingHelpField label="允许组合参考图" check description="仅在这条连接支持多人参考图时开启，并填写参考图上限。组合里的角色必须全部在当前镜头出镜，未匹配时仍按单人参考图处理。"><input type="checkbox" checked={!!form.supportsComboRef} onChange={event => setForm({...form, supportsComboRef:event.target.checked})} /></SettingHelpField>
                    </>}
                    <label className="ttm-native-field is-wide is-check"><span>保留原始图片，不转换为 WebP</span><input type="checkbox" checked={!!form.preservePng} onChange={event=>setForm({...form,preservePng:event.target.checked})}/></label></>}
                <label className="ttm-native-field"><span>API 地址</span><input className="ttm-native-input" type="url" required placeholder="https://…/v1" value={form.baseUrl} onChange={e => change('baseUrl', e.currentTarget.value)} /></label>
                <label className="ttm-native-field"><span>API 密钥</span><input className="ttm-native-input" type="password" autoComplete="new-password" maxLength={4000} value={form.apiKey} onChange={e => change('apiKey', e.currentTarget.value)} /></label>
                <div className="ttm-native-field is-wide">
                    <label htmlFor="ttm-native-connection-model">模型</label>
                    <ModelNameInput
                        inputId="ttm-native-connection-model"
                        value={form.model}
                        required
                        disabled={working}
                        placeholder={form.kind === 'image' && ['comfyui', 'webui', 'novelai'].includes(form.providerKind ?? '') ? '填写模型或检查点名称' : '先填写地址与密钥，再获取模型列表'}
                        connection={modelCatalogConnection}
                        onChange={value => change('model', value)}
                    />
                </div>
                <div className="ttm-native-actions"><button type="button" className="ttm-btn-secondary" disabled={working} onClick={() => setForm(undefined)}>取消</button>
                    <button type="submit" className="ttm-btn-primary" disabled={working}>保存连接</button></div>
            </form>}
    </div>;
}

const empty: PluginAccess = { assets: [], connections: [], origins: [] };
type Options = { id: string; label: string; detail?: string }[];
const assetLabel = { character: '角色卡', worldbook: '世界书', preset: '预设' } as const;
export function PluginResourceAccess({ plugin, disabled, onSave }: { plugin: InstalledPlugin; disabled: boolean; onSave(value: PluginAccess): void }) {
    const baseline = plugin.access ?? empty;
    const [grant, setGrant] = useState(baseline);
    const [models, setModels] = useState<ModelConnection[]>([]);
    const [error, setError] = useState('');
    const connections = connectionStore.useStore(state => state.items);
    const characters = workspaceStore.useStore(state => state.characters);
    const books = workspaceStore.useStore(state => state.lorebooks);
    const presets = workspaceStore.useStore(state => state.presets);
    const { permissions, origins } = plugin.manifest;
    useEffect(() => {
        if (!permissions.includes('models.use')) return;
        let alive = true;
        void connectionChoices().then(items => { if (alive) { setModels(items); setError(''); } }, () => { if (alive) setError('读取模型连接失败'); });
        return () => { alive = false; };
    }, [connections, permissions]);
    const choices = (key: keyof PluginAccess, label: string, options: Options, emptyText: string) => <fieldset className="ttm-native-grants">
        <legend>{label}</legend>
        {options.length ? options.map(option => <label className="ttm-native-grant" key={option.id}>
            <input type="checkbox" disabled={disabled} checked={grant[key].includes(option.id)} onChange={event => {
                const checked = event.currentTarget.checked;
                setGrant(state => ({ ...state, [key]: checked ? [...state[key], option.id] : state[key].filter(id => id !== option.id) }));
            }} /><span>{option.label}{option.detail && <small>{option.detail}</small>}</span>
        </label>) : <p className="ttm-settings-note">{emptyText}</p>}
    </fieldset>;
    const assets = permissions.includes('assets.write') ? resourceChoices({ characters, lorebooks: books, presets }) : [];
    const edited = (Object.keys(grant) as (keyof PluginAccess)[]).some(key => grant[key].length !== baseline[key].length || grant[key].some(id => !baseline[key].includes(id)));
    return <div className="ttm-native-access">
        {permissions.includes('models.use') && choices('connections', '模型连接', models.map(model => ({ id: model.id, label: model.label,
            detail: `${model.kinds.map(kind => kindLabels[kind]).join('、')} · ${model.model}` })), error || '没有可授权的连接')}
        {permissions.includes('assets.write') && choices('assets', '允许修改的资源', assets.map(asset => ({ ...asset, detail: assetLabel[asset.kind] })), '没有可授权的资源')}
        {permissions.includes('network.request') && choices('origins', '允许访问的网址', (origins ?? []).map(origin => ({ id: origin, label: origin })), '清单未声明网址')}
        {edited && <div className="ttm-native-actions"><button type="button" className="ttm-btn-secondary" disabled={disabled} onClick={() => setGrant(baseline)}>放弃修改</button>
            <button type="button" className="ttm-btn-primary" disabled={disabled} onClick={() => onSave(grant)}>保存授权</button></div>}
    </div>;
}
