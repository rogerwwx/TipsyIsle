import { useEffect, useMemo, useState } from 'react';
import { schemaRegistryStore, setSchemaValue } from '../registry/schema-registry';
import { archiveActivity, archiveSceneMemory, cancelSceneArchive, editSceneMemory, scenePath, sceneWaterLevel, type LedgerEdit } from '../store/workspace/scene-memory';
import { workspaceStore } from '../store/workspace/state';
import { getActiveCharacter, getActivePreset } from '../store/workspace/library';
import { scopedVariableStore } from '../store/scoped-variable-store';
import { globalRegexes } from '../store/global-regex-store';
import { AnchoredDialog } from './AnchoredDialog';
import { LedgerEditor, type EditTarget } from './LedgerEditor';
import { LedgerFacts } from './LedgerFacts';
import { cacheHitRate } from '../pipeline/message-metrics';
import { Icon } from './Icon';
import type { SceneArc } from '../pipeline/scene-arcs';
import './scene-ledger.css';

type Level = Awaited<ReturnType<typeof sceneWaterLevel>>;
const percent = (level: Level) => Math.round(100*level.used/Math.max(1,level.available));
const atHigh = (level: Level) => level.used >= Math.max(1,level.available)*level.marks.high;
const short = (value:number) => value < 1000 ? String(value) : `${(value/1000).toFixed(1)}k`;

export function SceneMemoryControls({ mobile, capsule=false }: { mobile: boolean; capsule?:boolean }) {
    const [anchor,setAnchor] = useState<HTMLElement>();
    const [level,setLevel] = useState<Level>();
    const [error,setError] = useState('');
    const state = workspaceStore.useStore(), {values} = schemaRegistryStore.useStore();
    const rules = scopedVariableStore.useStore(()=>globalRegexes());
    const card = getActiveCharacter(state), preset = getActivePreset(state);
    const needed = capsule || !!anchor;
    const generating = state.isGenerating;
    const path = useMemo(()=>needed && !generating ? scenePath(state) : undefined,[needed,generating,state.messages,state.chatMetadata,state.branchEpoch,state.activeLeafId,state.activeChatId,state.sessionKind]);
    const branch = path?.branchId;
    const progress = archiveActivity.useStore(value=>branch ? value.byBranch[branch] : undefined);
    useEffect(()=>{
        if (!needed || generating) return;
        let live=true;
        void sceneWaterLevel().then(next=>{if(live){setLevel(next);setError('');}},reason=>{if(live){setLevel(undefined);setError(String(reason.message??reason));}});
        return ()=>{live=false;};
    },[needed,generating,path?.version,state.lastAssembledPrompt,values,card,preset,rules,state.userName]);
    const current = level && level.version===path?.version ? level : undefined;
    const amount=current ? `${percent(current)}%` : '—';
    return <>{capsule ? <button type="button" className="ttm-ledger-entry" data-high={current && atHigh(current)} aria-haspopup="dialog" aria-label={`记忆账本，${current?'水位 '+amount:'水位待更新'}${progress?'，正在归档':''}`} title="记忆账本" onClick={event=>setAnchor(event.currentTarget)}><Icon name="bookmark" width={14} height={14}/><span>记忆</span>{amount}{progress && <i/>}</button> : <button type="button" className="ttm-btn-secondary" aria-haspopup="dialog" onClick={event=>setAnchor(event.currentTarget)}>记忆账本</button>}
        {anchor && <AnchoredDialog anchor={anchor} title="记忆账本" centered compact className="ttm-ledger-dialog" surface={mobile?'sheet':'dialog'} onClose={()=>setAnchor(undefined)}>{path ? <LedgerPanel key={path.branchId} path={path} current={current} progress={progress} error={error}/> : <p className="ttm-ledger">回复结束后更新账本。</p>}</AnchoredDialog>}</>;
}

function LedgerPanel({path,current,progress,error}:{path:ReturnType<typeof scenePath>;current?:Level;progress?:string;error:string}) {
    const {values}=schemaRegistryStore.useStore();
    const [factsTab,setFactsTab]=useState(false), [edit,setEdit]=useState<EditTarget>(), [busy,setBusy]=useState(false), [notice,setNotice]=useState('');
    const operate=async(operation:()=>Promise<string>)=>{setBusy(true);setNotice('');try{setNotice(await operation());setEdit(undefined);}catch(reason){setNotice(reason instanceof Error?reason.message:String(reason));}finally{setBusy(false);}};
    const disabled=busy || !!progress || !path.branchId;
    const save=(change:LedgerEdit,version=path.version)=>void operate(async()=>{await editSceneMemory(version,change);return '账本已保存。';});
    const retire=(arc:SceneArc)=>{if(window.confirm('从这一章回退？本章和后续章节及其自动事实将停用，原文保留。配置摘要连接后会尝试重建。'))void operate(async()=>{
        await editSceneMemory(path.version,{kind:'retire',id:arc.id});return values['memory.profile'] && scenePath().branchId===path.branchId ? `已回退。${await archiveSceneMemory(true,path.arcs.at(-1)!.time.toFloor)}` : '已回退。选择摘要连接后可重新归档。';});};
    const chapter=(arc:SceneArc)=><details key={arc.id} className="ttm-chapter"><summary><span className="ttm-chapter-heading"><b>#{arc.time.fromFloor}–{arc.time.toFloor}</b><strong>{arc.location}</strong><Icon name="chevron"/></span><small>{arc.time.storyTime}</small></summary><div className="ttm-chapter-body"><small>{arc.participants.join('、')}</small><p>{arc.summary}</p>{arc.verbatimQuotes.map((quote,index)=><blockquote key={index}>{quote.quote}<footer>{quote.speaker} · 第 {quote.floor} 楼</footer></blockquote>)}<div className="ttm-ledger-actions"><button disabled={disabled} onClick={()=>setEdit({type:'scene',arc,version:path.version})}>修正章节</button><button disabled={disabled} onClick={()=>retire(arc)}>作废并重建</button></div></div></details>;
    const arcs=new Map(path.arcs.map(arc=>[arc.id,arc]));
    const activeCount=path.facts.filter(fact=>fact.status==='active').length;
    return <section className="ttm-ledger"><header className="ttm-ledger-meter">{current ? <>
        <div className="ttm-meter-line"><strong>{percent(current)}%</strong><b data-high={atHigh(current)}>{current.used>current.available?'超出预算':atHigh(current)?'高水位':current.used<=current.available*current.marks.low?'低水位':'中水位'}</b><small>{current.used.toLocaleString()} / {current.available.toLocaleString()} Token</small></div>
        <div className="ttm-ledger-gauge" role="meter" aria-label="历史与记忆水位" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100,percent(current))} aria-valuetext={`${percent(current)}%`} data-overflow={current.used>current.available}><span style={{width:`${Math.min(100,percent(current))}%`}}/>{[current.marks.low,current.marks.high].map(mark=><i key={mark} style={{left:`${mark*100}%`}}/>)}</div>
        <small>目标线 {Math.round(current.marks.low*100)}% · 触发线 {Math.round(current.marks.high*100)}%</small><div>未归档 {current.working.length} 楼 · 续写 {short(current.workingTokens)} · 可读正文 {short(current.backlog)}</div>
        <small>连接窗口 {short(current.limit)} · {current.request?`上次请求估算 ${short(current.request.used)} / ${short(current.request.limit)}`:'暂无请求记录'}{cacheHitRate(current.request?.usage)!==undefined && ` · 缓存命中 ${cacheHitRate(current.request?.usage)}%`}</small>{current.pinsOverflow && <small>钉选超出单轮预算，未发送的事实仍保存在账本。</small>}
        </> : <span>{error || '正在计算水位…'}</span>}</header>
        <div className="ttm-ledger-actions ttm-archive-controls"><label className="ttm-ledger-toggle"><input role="switch" type="checkbox" checked={!!values['memory.auto']} onChange={event=>setSchemaValue('memory.auto',event.target.checked)}/><span aria-hidden="true"/>自动归档</label>{progress?<button onClick={()=>cancelSceneArchive(path.branchId)}>取消归档</button>:<button disabled={disabled||!values['memory.profile']} onClick={()=>void operate(()=>archiveSceneMemory(true))}><Icon name="archive"/>{busy?'处理中…':'立即归档'}</button>}</div>
        {!values['memory.profile']&&<small>在「设置 → 故事运行」选择摘要连接即可归档。</small>}<p role="status">{progress||notice}</p>
        <nav className="ttm-ledger-segments" aria-label="账本视图">{['章节时间轴','事实与伏笔'].map((name,index)=><button key={name} aria-pressed={factsTab===!!index} onClick={()=>{setFactsTab(!!index);setEdit(undefined);}}>{name}{index===1 && activeCount>0 && <b>{activeCount}</b>}</button>)}</nav>
        {edit && edit.version===path.version ? <LedgerEditor target={edit} busy={disabled} onCancel={()=>setEdit(undefined)} onSave={change=>save(change,edit.version)}/> : factsTab ? <LedgerFacts facts={path.facts} disabled={disabled} addDisabled={!path.nodes.length} add={()=>setEdit({type:'fact',version:path.version,floor:path.nodes.at(-1)!.floor+1,time:''})} edit={fact=>setEdit({type:'fact',version:path.version,fact,floor:fact.validFrom.floor,time:fact.validFrom.storyTime})} save={save}/> : <>
        {!path.arcs.length && <p>还没有已冻结的章节。归档后可在这里核对摘要和原话。</p>}
        {path.volumes.length>0 && <div className="ttm-chronicle">{path.volumes.map((volume,index)=><details key={volume.id} className="ttm-chapter is-volume"><summary><span className="ttm-chapter-heading"><strong>第 {index+1} 卷</strong><b>#{volume.fromFloor}–{volume.toFloor}</b><Icon name="chevron"/></span><small className="ttm-time-range"><Icon name="history"/>{volume.fromTime}<Icon name="arrow"/>{volume.toTime}</small></summary><div className="ttm-chapter-body"><small>冻结总纲 · 合并 {volume.arcIds.length} 个章节</small><p>{volume.summary}</p>{volume.milestones.length>0 && <><strong>核心里程碑</strong><ul>{volume.milestones.map((text,pos)=><li key={pos}>{text}</li>)}</ul></>}<div className="ttm-chronicle">{volume.arcIds.map(id=>arcs.get(id)).filter((arc):arc is SceneArc=>!!arc).map(chapter)}</div></div></details>)}</div>}
        {path.loose.length>0 && <><h4>近期章节</h4><div className="ttm-chronicle">{path.loose.map(chapter)}</div></>}
        </>}
    </section>;
}
