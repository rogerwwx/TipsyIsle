import { z } from 'zod';
import type { ReferenceIndexBatch, ReferenceFloorResult, ReplyMediaItem } from '../../../packages/plugin-sdk/index.js';
import { indexPartition, indexSlot, indexStorageKeys } from './profile-extensions';
import { runProfileHook } from './profile-hook';
import { backgroundDb, requestResult, transactionDone } from './background-store';
import { assertPluginActive, pluginById, reportPlugin, type InstalledPlugin } from './catalog';
import { liveStory, messageRef, settled, watchStory, type StoryView } from './story-port';
import type { ChatMessageNode } from '../../types';

export interface ReferenceCatalog { known:{name:string; aliases:readonly string[]}[]; speakers:string[] }
type Appearance = { label:string; floor:number; context:string };
type FloorRow = { id:string; stamp:string; mediaVersion:number; images:string[]; matches:[string,string][]; scene:string };
const storeName = 'lumina-reference-floors';
const batchSize = 24;

export async function openReferenceRows(key:string) {
    const db = await backgroundDb();
    const range = IDBKeyRange.bound([key], [key, []]);
    return {
        load:async ():Promise<FloorRow[]> => requestResult(db.transaction(storeName).objectStore(storeName).getAll(range)),
        write:async (rows:FloorRow[], removed:string[], reset=false) => {
            const tx=db.transaction(storeName,'readwrite'), done=transactionDone(tx), store=tx.objectStore(storeName);
            if (reset) store.delete(range);
            for (const id of removed) store.delete([key,id]);
            for (const row of rows) store.put(row,[key,row.id]);
            await done;
        },
    };
}

type ExtractRows = (floors:ReferenceIndexBatch['floors']) => Promise<ReferenceFloorResult[]>;
export function floorIndex(plugin:Pick<InstalledPlugin,'manifest'|'fingerprint'>, saved:FloorRow[], extract:ExtractRows) {
    const rows=new Map(saved.map(row=>[row.id,row]));
    let path:ChatMessageNode[] = [], todo:ChatMessageNode[] = [], removed:string[] = [];
    const signature=(node:ChatMessageNode)=>{const ref=messageRef(node);return JSON.stringify([ref.swipeId,ref.revision,node.speakerName,node.role,!!node.isHidden,settled(node)]);};
    const media=(node:ChatMessageNode)=>{const bucket=node.nativePluginReplies?.[messageRef(node).swipeId]?.[plugin.manifest.id];return bucket?.owner===plugin.fingerprint ? bucket : undefined;};
    return {
        update(next:ChatMessageNode[], focus?:number) {
            if (path===next && focus===undefined) return;
            path=next;
            const ids=new Set(path.map(node=>node.id)); removed=[...rows.keys()].filter(id=>!ids.has(id));
            todo=path.filter(node=>{const row=rows.get(node.id);return !row || row.stamp!==signature(node) || row.mediaVersion!==(media(node)?.version??0);});
            if (focus!==undefined) todo=[...todo.filter(node=>node.floor>focus),...todo.filter(node=>node.floor<=focus)];
        },
        get pending(){return todo.length>0 || removed.length>0;},
        async batch() {
            const changed:FloorRow[]=[], deleted=removed.splice(0); for(const id of deleted) rows.delete(id);
            const floors:ReferenceIndexBatch['floors']=[];
            let chars=0;
            while(todo.length && changed.length<batchSize && (!floors.length || chars+todo.at(-1)!.content.length<=60000)) {
                const node=todo.pop()!, prior=rows.get(node.id), stamp=signature(node), bucket=media(node);
                const items=bucket?.values.replyMedia;
                const images=Array.isArray(items) ? (items as unknown as ReplyMediaItem[]).flatMap(item=>item?.status==='ready' && Array.isArray(item.takes) ? item.takes.map(take=>take.id) : []) : [];
                const reuse=prior?.stamp===stamp;
                if(!reuse && !node.isHidden && settled(node) && node.role!=='system'){
                    floors.push({id:node.id,text:node.content,role:node.role,speaker:node.speakerName}); chars+=node.content.length;
                }
                changed.push({id:node.id,stamp,mediaVersion:bucket?.version??0,images,matches:reuse?prior.matches:[],scene:reuse?prior.scene:''});
            }
            const results=new Map((floors.length ? await extract(floors) : []).map(result=>[result.id,result]));
            for(const floor of floors)if(!results.has(floor.id))throw Error('插件未返回本批楼层索引');
            for(const row of changed){const result=results.get(row.id);if(result){row.matches=result.matches;row.scene=result.scene;}rows.set(row.id,row);}
            return {changed,deleted};
        },
        visible(cutoff:number) {
            const appeared=new Map<string,Appearance>();
            for(let index=path.length-1;index>=0;index--){const node=path[index];if(node.floor>cutoff)continue;
                const row=rows.get(node.id);if(!row || row.stamp!==signature(node))continue;
                for(const [name,label] of row.matches){const previous=appeared.get(name);if(!previous)appeared.set(name,{label,floor:node.floor,context:row.scene});else if(name===label)previous.label=name;}
            }
            return [...appeared];
        },
    };
}

type Runner={key:string; stop():Promise<void>; page(view:StoryView,cutoff:number):Promise<{rows:[string,Appearance][]; pending:boolean}>};
const active=new Map<string,Runner>();
let opening=Promise.resolve();
const idle=(callback:()=>void)=>{if(typeof requestIdleCallback==='function')requestIdleCallback(callback,{timeout:300});else setTimeout(callback,32);};

const resultSchema=z.array(z.strictObject({id:z.string(),matches:z.array(z.tuple([z.string().max(480),z.string().max(480)])).max(1024),scene:z.string().max(2000)})).max(batchSize);
export function stopReferenceIndex(id:string){void active.get(id)?.stop();active.delete(id);}
export async function resumeReferenceIndex(plugin:InstalledPlugin,view:StoryView){
    if(!view.route)return;
    const key=indexStorageKeys(plugin,view.route).catalogKey, db=await backgroundDb();
    const catalog:ReferenceCatalog|undefined=await requestResult(db.transaction(storeName).objectStore(storeName).get(key));
    const live=liveStory();
    if(catalog && live.route && !live.busy && live.ref?.routeId===view.ref?.routeId && indexStorageKeys(plugin,live.route).catalogKey===key)await referenceIndexPage(plugin,live,catalog,live.path.at(-1)?.floor??0,false,true);
}

export function referenceIndexPage(plugin:InstalledPlugin,view:StoryView,catalog:ReferenceCatalog,cutoff:number,reset:boolean,resuming=false){
    const route=view.route!, id=plugin.manifest.id, partition=indexPartition(plugin);
    const {catalogKey,rowKey}=indexStorageKeys(plugin,route);
    const catalogText=JSON.stringify(catalog);
    const cacheKey=JSON.stringify(rowKey[0]===1 ? [...rowKey,catalog] : rowKey), key=JSON.stringify([plugin.digest,cacheKey,catalogText]);
    const check=()=>{assertPluginActive(plugin);const current=pluginById(id),live=liveStory();if(live.route?.chatId!==route.chatId || live.route?.routeId!==route.routeId || !current || !indexSlot(current) || indexPartition(current)!==partition)throw Error('剧情或索引设置已改变');};
    const request=opening.then(async()=>{
        check();
        if(active.get(id)?.key!==key || reset){
            await active.get(id)?.stop();active.delete(id);
            const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(cacheKey));
            const store=await openReferenceRows(Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join(''));
            const db=await backgroundDb();
            const priorCatalog = !resuming && rowKey[0]!==1 ? await requestResult(db.transaction(storeName).objectStore(storeName).get(catalogKey)) : undefined;
            if(reset || priorCatalog && JSON.stringify(priorCatalog)!==catalogText)await store.write([],[],true);
            const controller=new AbortController();
            const index=floorIndex(plugin,await store.load(),async floors=>{
                const result=resultSchema.parse(await runProfileHook(plugin,'indexReferences',{...catalog,settings:plugin.settings,floors},controller.signal));
                if(result.length!==floors.length)throw Error('插件返回的索引与本批楼层不匹配');
                return result;
            });
            if(!resuming){const tx=db.transaction(storeName,'readwrite'),done=transactionDone(tx);tx.objectStore(storeName).put(catalog,catalogKey);await done;}
            let stopped=false, scheduled=false, lastPath:ChatMessageNode[]|undefined, serial=Promise.resolve();
            const flush=async()=>{const {changed,deleted}=await index.batch();check();controller.signal.throwIfAborted();if(changed.length||deleted.length)await store.write(changed,deleted);};
            const stop=()=>{stopped=true;controller.abort();unwatch();return serial.catch(()=>{});};
            const schedule=()=>{if(stopped||scheduled)return;scheduled=true;idle(()=>{
                serial=serial.then(async()=>{scheduled=false;if(stopped)return;
                    const live=liveStory();if(live.busy)return;
                    if(live.route?.chatId!==route.chatId || live.route?.routeId!==route.routeId){stopReferenceIndex(id);return;}
                    check();
                    lastPath=live.path;index.update(live.path);if(index.pending)await flush();if(index.pending)schedule();
                }).catch(error=>{if(stopped)return;stopReferenceIndex(id);reportPlugin(id,'参考图索引','error',0,String(error));});
            });};
            const unwatch=watchStory(()=>{if(!stopped)schedule();});
            active.set(id,{key,stop,page:async(current,floor)=>{
                await serial;if(stopped)throw Error('索引已切换，请重新打开。');
                if(lastPath!==current.path){index.update(current.path,floor);lastPath=current.path;serial=flush();await serial;}
                if(index.pending)schedule();return {rows:index.visible(floor),pending:index.pending};
            }});
        }
        try{return await active.get(id)!.page(view,cutoff);}catch(error){stopReferenceIndex(id);throw error;}
    });
    opening=request.then(()=>{},()=>{});return request;
}
