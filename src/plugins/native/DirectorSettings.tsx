import { useEffect, useState } from 'react';
import { canRun, changeNativePluginAccess, changeNativePluginSettings, errorMessage, pluginById, setNativePluginEnabled, uninstallNativePlugin, type InstalledPlugin } from './catalog';
import { connectionStore, connectionSummary, loadConnections, saveDirectorNsfwConnection, saveDirectorPolicy, type Connection, type ConnectionInput } from './connections';
import { PluginLogs, PluginSetting } from './PluginManager';
import { supportsGroupReferences } from './image-protocol';
import { studioSlot } from './studio-slot';

function ConnectionPolicyFields({connection,policy,protocol,prefix,run}:{connection:Connection;policy:{backendCapabilities?:ConnectionInput['backendCapabilities'];maxRefImages?:number;supportsComboRef?:boolean}|undefined;protocol:string;prefix?:string;run:(work:()=>Promise<void>)=>Promise<void>}) {
    const tag=prefix?`${prefix} `:'';
    return <>
        <label>{tag}模型特化补丁<select disabled={protocol==='novelai'} value={policy?.backendCapabilities?.backendProfile??policy?.backendCapabilities?.promptStyle??''} onChange={event=>{const value=event.target.value;void run(()=>saveDirectorPolicy(connection.id,{backendCapabilities:!value?undefined:value==='tag'||value==='natural'?{promptStyle:value}:{backendProfile:value as NonNullable<ConnectionInput['backendCapabilities']>['backendProfile']}}));}}><option value="">自动识别</option>{protocol==='openai' && <option value="gpt-image">GPT Image</option>}{['openai','gemini'].includes(protocol) && <option value="gemini-image">Nano Banana / Gemini</option>}{['comfyui','openai'].includes(protocol) && <option value="krea2">Krea 2（含 Identity Edit V2）</option>}{protocol!=='gemini' && <><option value="tag">标签系</option><option value="natural">自然语言</option></>}{policy?.backendCapabilities?.backendProfile && !['gpt-image','gemini-image','krea2'].includes(policy.backendCapabilities.backendProfile) && <option>{policy.backendCapabilities.backendProfile}</option>}</select><small>选择真实模型的导演指引，不更改发送给服务商的模型名。</small></label>
        {supportsGroupReferences(protocol) && <><label>{tag}单镜参考图上限<select value={policy?.maxRefImages??''} onChange={event=>void run(()=>saveDirectorPolicy(connection.id,{maxRefImages:Number(event.target.value)||undefined}))}><option value="">未指定</option>{Array.from({length:8},(_,index)=><option key={index}>{index+1}</option>)}</select><small>限制一次送出的图片张数，不限制镜头中的人数。</small></label><label><span><input type="checkbox" checked={!!policy?.supportsComboRef} onChange={event=>void run(()=>saveDirectorPolicy(connection.id,{supportsComboRef:event.target.checked}))}/> {tag}允许组合参考图</span><small>设置上限后，仅当组合成员全部入镜才可用一张图代替多张。</small></label></>}
    </>;
}

export function DirectorSettings({plugin,rebuild}:{plugin:InstalledPlugin;rebuild():void}) {
    const {items,policies}=connectionStore.useStore(state=>state), id=plugin.manifest.id;
    const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
    const run=async(work:()=>Promise<void>)=>{if(busy)return;setBusy(true);try{await work();setNotice('已保存。');}catch(error){setNotice(errorMessage(error));}finally{setBusy(false);}};
    useEffect(()=>{void loadConnections().catch(error=>setNotice(errorMessage(error)));},[]);
    const allImageChoices=items.filter(item=>item.kinds.includes('image'));
    const choices=allImageChoices.filter(item=>plugin.grants.includes('models.use') && plugin.access?.connections.includes(item.id));
    const selected=choices.find(item=>item.id===policies.preferred)??choices[0], policy=selected && policies.byId[selected.id], protocol=selected?connectionSummary(selected,false).providerKind??'openai':'openai';
    const sections=['生图连接与参考图策略','导演模式与出图节奏','画面呈现与画风','索引与维护'];
    const studio=studioSlot(plugin.manifest),section=(key:string)=>studio?.connectionSettings.includes(key)?0:studio?.appearanceSettings.includes(key)?2:1;
    const [draft,setDraft]=useState<typeof plugin.settings>({});
    const effectiveNsfwMode=draft.nsfw_mode??plugin.settings.nsfw_mode;
    const nsfwSelected=allImageChoices.find(item=>item.id===policies.nsfwPreferred);
    const nsfwAuthorized=!!nsfwSelected && plugin.grants.includes('models.use') && !!plugin.access?.connections.includes(nsfwSelected.id);
    const nsfwPolicy=nsfwSelected && policies.byId[nsfwSelected.id], nsfwProtocol=nsfwSelected?connectionSummary(nsfwSelected,false).providerKind??'openai':'openai';
    return <div className="ls-content">{sections.map((title,index)=><fieldset className="ls-card" disabled={busy} key={title}><legend><code>0{index+1}</code> {title}</legend>
        {index===0 && <><label>授权图片连接<select value={selected?.id??''} onChange={event=>void run(()=>saveDirectorPolicy(event.target.value,{},true))}>{!choices.length && <option>暂无已授权图片连接</option>}{choices.map(item=><option key={item.id} value={item.id}>{item.label} · {item.model}</option>)}</select><small>新分镜使用所选连接；旧镜头保留原连接。授权在宿主插件权限页管理。</small></label>
            {selected && <ConnectionPolicyFields connection={selected} policy={policy} protocol={protocol} run={run}/>}
            {effectiveNsfwMode==='nsfw' && <><label>NSFW 专用生图连接<select value={nsfwSelected?.id??''} onChange={event=>{const value=event.target.value;void run(async()=>{if(!value){await saveDirectorNsfwConnection(null);return;}const current=pluginById(id);if(!current || !canRun(current))throw Error('插件已改变');if(current.grants.includes('models.use') && !current.access?.connections.includes(value))await changeNativePluginAccess(id,{assets:current.access?.assets??[],origins:current.access?.origins??[],connections:[...(current.access?.connections??[]),value]});await saveDirectorNsfwConnection(value);});}}><option value="">跟随默认生图连接</option>{allImageChoices.map(item=><option key={item.id} value={item.id}>{item.label} · {item.model}{!plugin.access?.connections.includes(item.id)?'（选择后自动授权）':''}</option>)}</select><small>仅明确 NSFW（explicit）镜头走此连接，常规与轻性感镜头继续使用上方默认生图连接；复用「插件专用连接」里的图片连接，选择未授权项会自动授权给浮光。</small></label>
                {nsfwSelected && !nsfwAuthorized && <small>当前连接尚未授权给浮光，重新选择或前往宿主插件权限页勾选后生效。</small>}
                {nsfwSelected && nsfwSelected.id!==selected?.id && <ConnectionPolicyFields connection={nsfwSelected} policy={nsfwPolicy} protocol={nsfwProtocol} prefix="NSFW 连接" run={run}/>}</>}
        </>}
        {plugin.manifest.settings?.filter(field=>section(field.id)===index).map(field=><PluginSetting key={field.id} field={field} value={draft[field.id]??plugin.settings[field.id]} lumina={false} onChange={value=>setDraft({...draft,[field.id]:value})}/>)}
        {Object.keys(draft).some(key=>section(key)===index) && <button onClick={()=>void run(async()=>{const current=pluginById(id);if(!current || !canRun(current))throw Error('插件已改变');await changeNativePluginSettings(id,{...current.settings,...draft});setDraft({});})}>保存设置</button>}
        {index===3 && <><button onClick={rebuild}>重新校准角色索引</button><small>仅在档案缺漏时使用。平时自动增量维护。</small><details><summary>运行日志</summary><PluginLogs id={id}/></details><div className="ls-maintenance"><button onClick={()=>void run(()=>setNativePluginEnabled(id,false))}>停用{plugin.manifest.name}</button><button onClick={()=>{if(confirm(`卸载${plugin.manifest.name}？已有数据会保留。`))void run(()=>uninstallNativePlugin(id));}}>卸载插件</button></div></>}
    </fieldset>)}<small role="status">{notice}</small></div>;
}
