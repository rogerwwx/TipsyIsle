import { useMemo,useState } from 'react';
import { categories,type TemporalFact } from '../pipeline/temporal-ledger';
import type { LedgerEdit } from '../store/workspace/scene-memory';
import { categoryName,statusName } from './LedgerEditor';
import { Icon } from './Icon';

export function factThreads(facts:TemporalFact[]) {
    const byId=new Map(facts.map(fact=>[fact.id,fact])), links=new Map<string,string[]>();
    for(const fact of facts){const old=fact.supersedes && byId.get(fact.supersedes);
        if(old && old!==fact && old.status==='superseded' && old.validUntil && old.validUntil.floor<=fact.validFrom.floor){const list=links.get(old.id)??[];list.push(fact.id);links.set(old.id,list);}}
    const previous=new Map<string,TemporalFact>(), parents=new Set<string>();
    for(const [id,children] of links)if(children.length===1){previous.set(children[0],byId.get(id)!);parents.add(id);}
    const shown=new Set<string>();
    const threads=facts.filter(fact=>!parents.has(fact.id)&&fact.status!=='superseded').sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||b.validFrom.floor-a.validFrom.floor).map(head=>{
        const history:TemporalFact[]=[];let old=previous.get(head.id);
        while(old&&!shown.has(old.id)){history.push(old);shown.add(old.id);old=previous.get(old.id);}
        return {head,history:history.reverse()};});
    return {threads,orphaned:facts.filter(fact=>fact.status==='superseded'&&!shown.has(fact.id))};
}

export function LedgerFacts({facts,disabled,addDisabled,add,edit,save}:{facts:TemporalFact[];disabled:boolean;addDisabled:boolean;add():void;edit(fact:TemporalFact):void;save(change:LedgerEdit):void}) {
    const [status,setStatus]=useState('全部'),[category,setCategory]=useState('全部');
    const {threads,orphaned}=useMemo(()=>factThreads(facts),[facts]);
    const present=categories.filter(key=>facts.some(fact=>fact.category===key));
    const selected=present.some(key=>key===category)?category:'全部';
    const matches=(fact:TemporalFact)=>selected==='全部'||fact.category===selected;
    const visible=threads.filter(({head,history})=>[head,...history].some(matches)&&(status==='全部'||(status==='进行中'?head.status==='active':status==='已演进'?history.length>0:head.status!=='active')));
    const older=status==='全部'||status==='已演进'?orphaned.filter(matches):[];
    const record=(fact:TemporalFact,past=false)=><div className={past?'ttm-old-fact':'ttm-fact-record'} key={fact.id}>
        <div className="ttm-fact-meta"><b>{categoryName[fact.category]}</b><span>{statusName[fact.status]}</span><small>第 {fact.validFrom.floor} 楼 · {fact.validFrom.storyTime}</small>{fact.pinned&&<Icon name="pin" aria-label="已钉选" aria-hidden={false}/>}</div>
        <div className="ttm-entity-list">{fact.entities.map((name,index)=><span key={index}>{name}</span>)}</div><p>{fact.statement}</p>
        {fact.validUntil&&<small>第 {fact.validUntil.floor} 楼{fact.status==='superseded'?'被替代':'结束'} · {fact.validUntil.storyTime} · {fact.validUntil.reason}</small>}
        <div className="ttm-ledger-actions"><button disabled={disabled} aria-pressed={!!fact.pinned} onClick={()=>save({kind:'pin',id:fact.id,pinned:!fact.pinned})}><Icon name="pin"/>{fact.pinned?'取消钉选':'钉选'}</button><button disabled={disabled} onClick={()=>edit(fact)}><Icon name="edit"/>编辑</button><button disabled={disabled} onClick={()=>{if(window.confirm('从当前路线的账本中删除这条事实？不会删除原文。'))save({kind:'remove',id:fact.id});}}><Icon name="trash"/>删除</button></div></div>;
    return <section className="ttm-dossiers"><div className="ttm-fact-tools"><label>状态 <select className="ttm-select-input" value={status} onChange={event=>setStatus(event.target.value)}>{['全部','进行中','已演进','已解决'].map(text=><option key={text}>{text}</option>)}</select></label><button disabled={disabled||addDisabled} onClick={add}><Icon name="plus"/>新增事实</button></div>
        {!!present.length&&<div className="ttm-fact-categories" role="group" aria-label="事实类别">{['全部',...present].map(key=><button key={key} aria-pressed={selected===key} onClick={()=>setCategory(key)}>{categoryName[key as TemporalFact['category']]??key}</button>)}</div>}
        {visible.map(({head,history})=><article key={head.id} className="ttm-dossier" data-category={head.category}>{record(head)}{!!history.length&&<details key={status} open={status==='已演进'||undefined} className="ttm-evolution"><summary><Icon name="branch"/>已演进 · 替代了 {history.length} 条旧线索</summary><div>{history.map(old=>record(old,true))}<small>{head.status==='active'?'现行':'最后'}版本 · 第 {head.validFrom.floor} 楼生效</small></div></details>}</article>)}
        {!!older.length&&<details className="ttm-orphans"><summary>历史已替代记录 · {older.length}</summary>{older.map(old=>record(old,true))}</details>}
        {!visible.length&&!older.length&&<p>{facts.length?'没有符合筛选条件的事实。':'尚未记录事实。归档时会提取，也可以手动新增。'}</p>}
    </section>;
}
