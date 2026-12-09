import { useEffect, useRef, useState } from 'react';
import type { LuminaPlan } from '../../../packages/plugin-sdk/lumina-plan';
import type { MediaLabel } from '../../../packages/plugin-sdk/index.js';
import { hostMessageHidden } from '../../compatibility/chat-message-codec';
import { saveExport } from '../../core/platform-files';
import { Icon } from '../../shell/Icon';
import { attachmentRecord } from './attachment-record';
import { errorMessage, type InstalledPlugin } from './catalog';
import { FilmThumbnail } from './FilmThumbnail';
import { loadMedia, mediaIdentity } from './media';
import { ReferenceBlock } from './PluginSurface';
import {openPluginMessageCommand} from './PluginCommands';
import { currentMediaTake, dispatchMediaAction, projectFloorMedia, type MediaProjection } from './reply-media';
import { messageRef, type StoryView } from './story-port';
import type { ChatMessageNode } from '../../types';

function floorPlan(node:ChatMessageNode,plugin:InstalledPlugin){
    const ref=messageRef(node), record=attachmentRecord(node,ref,plugin), legacy=node.luminaDirections?.[ref.swipeId];
    const plan=(record?.value as unknown as {plan?:LuminaPlan})?.plan ?? (legacy?.owner===plugin.fingerprint?legacy.plan:undefined);
    return plan?.revision===ref.revision && Array.isArray(plan.frames)?plan:undefined;
}
type Frame={slot:MediaProjection;id:string;actors:MediaLabel[];excerpt:string};
function floorFrames(node:ChatMessageNode,plugin:InstalledPlugin):Frame[]{
    if(!node.nativePluginReplies)return [];
    const ref=messageRef(node),bucket=node.nativePluginReplies[ref.swipeId]?.[plugin.manifest.id];
    if(bucket?.owner!==plugin.fingerprint || !Array.isArray(bucket.values.replyMedia))return [];
    const plan=plugin.manifest.mediaLabels?undefined:floorPlan(node,plugin);
    return projectFloorMedia(node,plugin.manifest.id).flatMap(slot=>{
        const take=currentMediaTake(slot.item);if(!take || slot.plugin.digest!==plugin.digest || slot.plugin.manifest.id!==plugin.manifest.id)return [];
        const frame=plan?.frames.find(frame=>slot.item.slotId===`inline-${frame.index}`), independent=!plugin.manifest.mediaLabels && (bucket.values.filmActors as unknown as Record<string,string[]>)?.[take.id];
        const actors=frame?.referencePlan?.actors.map(actor=>({name:actor.name,image:actor.single}))??frame?.request?.actors?.flatMap(actor=>actor.name?[{name:actor.name,image:actor.reference}]:[])??(Array.isArray(independent)?independent.map(name=>({name})):[]);
        return [{slot,id:take.id,actors:actors.map(actor=>({...actor,id:actor.name})),excerpt:frame?.anchor || (slot.item.anchor?.kind==='paragraph' && slot.item.anchor.excerpt) || node.content.replace(/<[^>]+>/g,' ').trim().slice(0,200)}];
    });
}
function stepReel(button:HTMLButtonElement,direction:number){
    const frame=button.closest('section'),reel=frame?.parentElement,next=direction<0?frame?.previousElementSibling:frame?.nextElementSibling;
    if(reel && next){const target=next.getBoundingClientRect(), track=reel.getBoundingClientRect();reel.scrollBy({left:target.left-track.left+(target.width-track.width)/2,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});}
}
function distinctTitle(label:string,excerpt:string){
    const normalize=(value:string)=>value.normalize('NFKC').replace(/\s+/g,'').replace(/(?:…|\.{3})+$/u,'');
    const title=normalize(label);return title && !normalize(excerpt).startsWith(title)?label:undefined;
}
export function StoryFilmstrip({view,plugin,jump,onExport}:{view:StoryView;plugin:InstalledPlugin;jump(node:ChatMessageNode):void;onExport(signal:AbortSignal):Promise<void>}){
    const [frames,setFrames]=useState<Frame[]>([]),[actor,setActor]=useState(''),[marked,setMarked]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState('');
    const owner=mediaIdentity(plugin);
    const strip=useRef<HTMLDivElement>(null);
    const exporting=useRef<AbortController>(),noticeTimer=useRef<ReturnType<typeof setTimeout>>();
    const [busy,setBusy]=useState(false),[notice,setNotice]=useState('');
    useEffect(()=>()=>{exporting.current?.abort();clearTimeout(noticeTimer.current);},[]);
    const download=async()=>{if(exporting.current)return;const controller=new AbortController();exporting.current=controller;setBusy(true);clearTimeout(noticeTimer.current);setNotice('');
        try{await onExport(controller.signal);if(!controller.signal.aborted)setNotice('纪事已导出');}catch(reason){if(!controller.signal.aborted)setNotice(errorMessage(reason));}
        finally{exporting.current=undefined;if(!controller.signal.aborted){setBusy(false);noticeTimer.current=setTimeout(()=>setNotice(''),3500);}}};
    useEffect(()=>{let index=0,timer:ReturnType<typeof setTimeout>;const result:Frame[]=[];setLoading(true);const controller=new AbortController();setError('');
        const finish=async()=>{try{if(plugin.manifest.mediaLabels){const {describeMedia}=await import('./media-labels');const labels=await describeMedia(view,plugin,result.map(frame=>frame.slot),controller.signal,reason=>{if(!controller.signal.aborted)setError(errorMessage(reason));});for(const frame of result)frame.actors=labels.get(frame.slot.key)??frame.actors;}}
            catch(reason){if(!controller.signal.aborted)setError(errorMessage(reason));}if(!controller.signal.aborted){setFrames(result);setLoading(false);}};
        const step=()=>{const end=Math.min(view.path.length,index+24);for(;index<end;index++){const node=view.path[index];if(!hostMessageHidden(node,view.chatMetadata))result.push(...floorFrames(node,plugin));}
            if(index<view.path.length)timer=setTimeout(step,8);else void finish();};
        timer=setTimeout(step,0);return ()=>{clearTimeout(timer);controller.abort();};
    },[view.path,view.chatMetadata,view.storage,plugin]);
    useEffect(()=>{if(matchMedia('(prefers-reduced-motion: reduce)').matches)return;const container=strip.current;if(!container)return;
        const bounds=container.closest('.ttm-asset-dialog-content')?.getBoundingClientRect();if(!bounds)return;const visible:HTMLElement[]=[];
        for(const frame of container.querySelectorAll<HTMLElement>('.ls-reel>section')){const rect=frame.getBoundingClientRect();if(rect.bottom<bounds.top || rect.left>=bounds.right || rect.right<=bounds.left)continue;if(rect.top>bounds.bottom||visible.length===4)break;visible.push(frame);}
        visible.forEach((frame,index)=>{frame.style.setProperty('--ls-delay',`${index*40}ms`);frame.dataset.enter='';});return ()=>visible.forEach(frame=>delete frame.dataset.enter);
    },[actor,marked]);
    const cast=new Map<string,MediaLabel>(),floors=new Map<string,(Frame & {number:number})[]>();let count=0;
    for(const [index,frame] of frames.entries()){for(const member of frame.actors)if(!cast.get(member.id)?.image)cast.set(member.id,member);
        if(actor && !frame.actors.some(member=>member.id===actor) || marked && frame.slot.item.presentation!=='bookmark')continue;
        const key=frame.slot.node.id;if(!floors.has(key))floors.set(key,[]);floors.get(key)!.push({...frame,number:index+1});count++;}
    const save=async(frame:Frame)=>{const {blob,handle}=await loadMedia(owner,frame.id);await saveExport(blob,handle.name||`frame-${frame.slot.node.floor}.${blob.type.split('/')[1]}`);};
    return <section className="ls-content"><div className="ls-filters" aria-label="出镜角色"><button aria-pressed={!actor} onClick={()=>setActor('')}>全员</button>{[...cast.values()].map(({id,name,image})=><button key={id} aria-pressed={actor===id} onClick={()=>setActor(actor===id?'':id)}><ReferenceBlock owner={owner} permissions={plugin.grants} block={{type:'reference',label:name,image}}/></button>)}</div>
        <div className="ls-parameters ls-strip-tools"><button type="button" role="switch" aria-checked={marked} onClick={()=>setMarked(!marked)}>仅看书签</button><code>{String(count).padStart(2,'0')} FRAMES</code><button disabled={busy} onClick={()=>void download()}>{busy?'正在导出…':'导出纪事'}</button>{notice && <output className="ls-export-toast" role="status">{notice}</output>}</div>
        {error && <small role="alert">{error}</small>}{loading && <small role="status">正在读取本线底片…</small>}
        {floors.size>0?<div className="ls-strip" ref={strip}>{[...floors].map(([key,shots])=><article key={key} className="ls-floor">
            <div className="ls-reel">{shots.map((frame,index)=>{const title=distinctTitle(frame.slot.item.label,frame.excerpt);return <section key={frame.slot.key}><header><code>FLOOR #{frame.slot.node.floor}</code><code>FRAME {String(frame.number).padStart(2,'0')}A</code></header>
                <div className="ls-frame-image"><FilmThumbnail owner={owner} id={frame.id} label={frame.slot.item.label}/>{shots.length>1 && <div className="ls-frame-pager" role="group" aria-label="本楼底片"><button aria-label="上一帧" disabled={index===0} onClick={event=>stepReel(event.currentTarget,-1)}>‹</button><code>{index+1} / {shots.length}</code><button aria-label="下一帧" disabled={index===shots.length-1} onClick={event=>stepReel(event.currentTarget,1)}>›</button></div>}</div>
                {title && <h4>{title}</h4>}<blockquote className="ls-excerpt">{frame.excerpt}</blockquote><footer><button onClick={()=>jump(frame.slot.node)}>跳回第 {frame.slot.node.floor} 楼 <Icon name="arrow"/></button><button aria-label="保存底片" onClick={()=>void save(frame).catch(error=>setError(errorMessage(error)))}><Icon name="download"/></button><button aria-label="切换书签" aria-pressed={frame.slot.item.presentation==='bookmark'} onClick={()=>void dispatchMediaAction(frame.slot,'bookmark').catch(error=>setError(errorMessage(error)))}><Icon name="bookmark"/></button></footer>
                {!!frame.slot.item.actions?.length && <details><summary>图片操作</summary>{frame.slot.item.actions.filter(action=>action.commandId).map(action=><button key={action.id} onClick={()=>{try{openPluginMessageCommand(plugin.manifest.id,action.commandId!,frame.slot.node,{id:frame.id,slotId:frame.slot.item.slotId});}catch(error){setError(errorMessage(error));}}}>{action.label}</button>)}</details>}</section>;})}</div></article>)}</div>:!loading && <p>{marked || actor?'没有符合筛选的底片。':'本线还没有已显影的底片。'}</p>}</section>;
}
