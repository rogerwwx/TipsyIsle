import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { z } from 'zod';
import type { BackgroundMediaPhase, JsonMap, Permission } from '../../../packages/plugin-sdk/index.js';
import { androidGenerationAvailable } from '../../core/android-generation';
import { isLocalNetworkAddress, requireLocalNetwork } from '../../core/native-runtime';
import { addressedStorage } from './addressed-storage';
import { toBase64 } from './bytes';
import { activePlugins, assertPluginActive, initializeNativePlugins, loadPluginPackage, nativePluginStore, type InstalledPlugin } from './catalog';
import { authorizedConnection } from './connections';
import { refSchema, routeSchema, signature } from './edits';
import { PluginApiError } from './errors';
import { generateImage, type BackgroundImagePlan } from './image-adapter';
import { imageRequest, type ImagePromptReceipt } from './image-protocol';
import { loadMedia, mediaIdentity, saveMedia, transcodeToWebP } from './media';
import type { PluginPackage } from './package';
import { replyMediaItemSchema } from './reply-media-schema';
import { messageRef, nativeStoryBusy, sameMessageRef, settled, watchStory } from './story-port';
import type { StoryView } from './story-port';
import { readChat, resolveRoute } from './story-data';
import { validateJson } from './storage';
import { recordDiagnostic } from '../../core/diagnostics';

const jobId = z.string().min(1).max(480);
const id = z.string().regex(/^[a-f0-9]{64}$/);
const phase = z.enum(['queued','running','ready','failed','cancelled','interrupted','acknowledged']);
const slot = replyMediaItemSchema.omit({status:true,revision:true,takes:true,activeTake:true,generationId:true});
const row = z.strictObject({key:z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,95}$/).refine(value=>!['constructor','prototype','replyMedia','dismissedAttachmentSlots'].includes(value)),fields:z.record(z.string(),z.json())});
const payload = z.record(z.string(),z.json());
const batch = z.strictObject({parallel:z.union([z.literal(1),z.literal(2)]).default(2),jobs:z.array(z.strictObject({jobId,request:imageRequest,route:routeSchema,reply:refSchema,slot,resultRow:row.optional(),onSaved:payload.optional(),expectedModel:z.string().max(300).optional()})).min(1).max(64)});
const bindingSchema = z.object({owner:z.string(),connection:z.string(),route:routeSchema,reply:refSchema,slot,preservePng:z.boolean(),receipt:z.custom<ImagePromptReceipt>(),resultRow:row.optional(),onSaved:payload.optional(),prompt:z.string().max(1000),createdAt:z.number()});
type Binding = z.infer<typeof bindingSchema>;
type Entry = {id:string;phase:BackgroundMediaPhase;outcome?:'ready'|'failed'|'cancelled'|'interrupted';binding:Binding | {owner:string};mime:string|null;seed:number|null};
type NativeUpload = {body:string;content_type:string;node:string;input:string};
type NativeJob = Pick<BackgroundImagePlan,'url'|'approvedOrigin'|'headers'|'output'|'poll'|'seed'> & {id:string;body:string;uploads:NativeUpload[];binding:Binding};
const manifest = (id?:string)=>invoke<Entry[]>('tipsy_media_manifest',{id});
const control = (id:string,action:'ack'|'cancel'|'discard')=>invoke('tipsy_media_control',{id,action});
const permitFor = (plugin:InstalledPlugin) => (permission:Permission) => {
    if (!plugin.grants.includes(permission)) throw new PluginApiError('PERMISSION_DENIED','媒体任务不再具有原授权');
};
const address = (binding:Pick<Binding,'route'|'reply'>)=>({route:binding.route,reply:binding.reply});
const toMediaId = (id:string) => `${id.slice(0,8)}-${id.slice(8,12)}-4${id.slice(13,16)}-8${id.slice(17,20)}-${id.slice(20,32)}`;

const packetSize=256*1024;
async function stage(body:string|FormData, staged:string[], signal:AbortSignal) {
    const request = new Response(body);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const token = (crypto.randomUUID()+crypto.randomUUID()).replaceAll('-','').padEnd(64,'0');
    staged.push(token);
    if (bytes.length>32*1024*1024) throw new PluginApiError('QUOTA_EXCEEDED','图片请求体超过限制');
    for (let offset=0;offset<bytes.length;offset+=packetSize) {
        signal.throwIfAborted();
        await invoke('tipsy_media_stage',{id:token,offset,packet:toBase64(bytes.subarray(offset,offset+packetSize))});
    }
    return {body:token,contentType:request.headers.get('content-type') ?? 'application/octet-stream'};
}

async function readResult(entry:Entry,signal:AbortSignal) {
    const parts:BlobPart[]=[];
    for(let offset=0;;) {
        signal.throwIfAborted();
        const packet=await invoke<ArrayBuffer|number[]>('tipsy_media_result',{id:entry.id,offset});
        const bytes=Array.isArray(packet)?Uint8Array.from(packet):new Uint8Array(packet);
        if (!bytes.length) break;
        parts.push(bytes);
        offset+=bytes.length;
        if (bytes.length<packetSize) break;
    }
    return new Blob(parts,{type:entry.mime??'image/png'});
}

export async function backgroundMediaRpc(plugin:InstalledPlugin,pkg:PluginPackage,action:string,args:unknown,signal:AbortSignal,check:()=>void) {
    const owner=mediaIdentity(plugin),permit=permitFor(plugin);
    if (action==='submit') {
        const input=batch.parse(args),staged:string[]=[];
        const paths=new Map<string, Awaited<ReturnType<typeof resolveRoute>>['path']>();
        async function verifyTarget(item:Pick<Binding,'route'|'reply'>) {
            const key=JSON.stringify([item.route.chatId,item.route.routeId]);
            let path=paths.get(key);
            if (!path) {path=(await resolveRoute(await readChat(item.route.chatId),item.route)).path;paths.set(key,path);}
            const node=path.find(node=>sameMessageRef(messageRef(node),item.reply));
            if (!node || !settled(node) || node.role!=='assistant') throw new PluginApiError('STALE_REPLY','后台媒体只能绑定已保存的助手回复');
        }
        let handedOff=false;
        try {
            const jobs:(NativeJob | {id:string;existing:true})[]=[];
            for (const item of input.jobs) {
                const key=await signature([owner,item.route,item.reply,item.jobId]);
                if (jobs.some(job=>job.id===key)) throw new PluginApiError('INVALID_ARGUMENT','批次中有重复的媒体任务编号');
                const existing=(await manifest(key))[0];
                if (existing) { jobs.push({id:key,existing:true as const}); continue; }
                await verifyTarget(item);
                const connection=await authorizedConnection(item.request.connection,'image',plugin.access?.connections??[],plugin.manifest.id);
                if (item.expectedModel && item.expectedModel!==connection.model) throw new PluginApiError('UNAVAILABLE','原图片模型已变更');
                if (isLocalNetworkAddress(connection.baseUrl)) await requireLocalNetwork();
                const plan=await generateImage(connection,{...item.request,singleSubmission:true},owner,plugin.grants,signal,true);
                const payload=await stage(plan.body,staged,signal);
                if (plan.body instanceof FormData) plan.headers['content-type']=payload.contentType;
                const uploads:NativeUpload[]=[];
                for (const upload of plan.uploads??[]) {
                    const file=await stage(upload.file,staged,signal);
                    uploads.push({body:file.body,content_type:file.contentType,node:upload.node,input:upload.input});
                }
                const binding={owner,connection:connection.id,...address(item),slot:item.slot,preservePng:plan.preservePng,receipt:plan.receipt,resultRow:item.resultRow,onSaved:item.onSaved,prompt:item.request.prompt.slice(0,1000),createdAt:Date.now()};
                const safeBinding=bindingSchema.parse(validateJson(JSON.parse(JSON.stringify(binding)),64_000));
                jobs.push({id:key,url:plan.url,approvedOrigin:plan.approvedOrigin,headers:plan.headers,body:payload.body,output:plan.output,poll:plan.poll,uploads,seed:plan.seed,binding:safeBinding});
            }
            const pending=jobs.filter((job):job is NativeJob=>!('existing' in job));
            paths.clear();
            for (const job of pending) await verifyTarget(job.binding);
            check();
            if (pending.length) {handedOff=true;await invoke('tipsy_media_submit',{jobs:pending,parallel:input.parallel});}
            return {jobs:jobs.map(job=>job.id)};
        } catch (error) {
            if (!handedOff) await Promise.allSettled(staged.map(key=>control(key,'discard')));
            throw error;
        }
    }
    if (action==='read') {
        const input=z.strictObject({jobId:id,after:phase.optional(),waitMs:z.number().int().min(0).max(1500).optional()}).parse(args);
        const read=async()=>{const entry=(await manifest(input.jobId))[0];return entry?.binding.owner===owner?entry:undefined;};
        let entry=await read();
        if (entry && input.after===entry.phase && ['queued','running','ready'].includes(entry.phase) && input.waitMs) {
            await watchProgress(input.waitMs,signal); entry=await read();
        }
        if (!entry) return null;
        const media=entry.phase==='acknowledged' ? await loadMedia(owner,toMediaId(entry.id)).then(value=>value.handle,()=>undefined) : undefined;
        return {jobId:entry.id,phase:entry.phase,...(entry.outcome && {outcome:entry.outcome}),...(media && {media})};
    }
    if (action==='list') {
        const input=z.strictObject({route:routeSchema,reply:refSchema}).parse(args);
        return (await manifest()).flatMap(entry=>{
            const bound=bindingSchema.safeParse(entry.binding);
            return bound.success && bound.data.owner===owner && bound.data.route.chatId===input.route.chatId && bound.data.route.routeId===input.route.routeId && sameMessageRef(bound.data.reply,input.reply)
                ? [{jobId:entry.id,phase:entry.phase,slotId:bound.data.slot.slotId}] : [];
        });
    }
    if (action==='cancel') {
        const key=id.parse(args),entry=(await manifest(key))[0];
        if (entry?.binding.owner===owner) await control(key,'cancel');
        return;
    }
    throw new PluginApiError('INVALID_ARGUMENT','未知媒体操作');
}

const transient=(entry:Entry)=>entry.phase==='queued'||entry.phase==='running';
async function importOne(entry:Entry, plugin:InstalledPlugin, pkg:PluginPackage) {
    const data=bindingSchema.parse(entry.binding), mediaId=toMediaId(entry.id), permit=permitFor(plugin);
    const check=()=>{assertPluginActive(plugin);permit('media.manage');permit('ui.surface');};
    const signal=AbortSignal.timeout(15000);
    check();
    let linked=false;
    try {
        const read=()=>addressedStorage(pkg,'readAt',address(data),permit,check,signal);
        let snapshot=await read();
        let imported=false;
        for(let attempt=0;attempt<3;attempt++) {
            const slots=Array.isArray(snapshot.values.replyMedia)?snapshot.values.replyMedia:[];
            const old=slots.flatMap(raw=>{const parsed=replyMediaItemSchema.safeParse(raw);return parsed.success && parsed.data.slotId===data.slot.slotId && parsed.data.revision===data.reply.revision ? [parsed.data]:[];})[0];
            if (old?.takes?.some(take=>take.id===mediaId)) {linked=true;break;}
            if (Array.isArray(snapshot.values.dismissedAttachmentSlots) && snapshot.values.dismissedAttachmentSlots.includes(`${data.reply.revision}/${data.slot.slotId}`)) break;
            const takes=[...old?.takes??[]];
            if (entry.phase==='ready' && !imported) {
                if (!await loadMedia(data.owner,mediaId).then(()=>true,()=>false)) {
                    const blob=await readResult(entry,signal);
                    const final=data.preservePng?blob:await transcodeToWebP(blob).catch(()=>blob);
                    await saveMedia(data.owner,'生成图像',final,signal,data.receipt,mediaId);
                }
                imported=true;
            }
            if (imported) takes.push({id:mediaId,...(entry.seed==null?{}:{seed:entry.seed}),createdAt:data.createdAt,prompt:data.prompt});
            const latest=takes.slice(-4);
            const next=replyMediaItemSchema.parse({...old,...data.slot,revision:data.reply.revision,status:latest.length?'ready':'failed',
                ...(latest.length && {takes:latest,activeTake:imported?latest.length-1:old?.activeTake??latest.length-1}),
                ...(!imported && {subtitle:'未取得完成回执，不自动重试'})});
            const set={replyMedia:[...slots.filter(raw=>!raw||typeof raw!=='object'||Array.isArray(raw)||raw.slotId!==next.slotId),next]} as JsonMap;
            if (imported && data.resultRow) {
                const {key,fields}=data.resultRow;
                const oldRows=snapshot.values[key];
                set[key]={...(oldRows && typeof oldRows==='object' && !Array.isArray(oldRows) ? oldRows : {}),[mediaId]:fields};
                const kept=new Set(latest.map(take=>take.id));
                for(const take of old?.takes??[]) if (!kept.has(take.id)) delete set[key][take.id];
            }
            const patch = (value:JsonMap) => addressedStorage(pkg,'patchAt',{...address(data),expectedVersion:snapshot.version,patch:{set:value,operationId:`media:${entry.id}`}},permit,check,signal);
            try { await patch(set); linked=imported; break; }
            catch(error) {
                if (data.resultRow && (error as {code?:string}).code==='QUOTA_EXCEEDED' && imported) {await patch({replyMedia:set.replyMedia});linked=true;break;}
                if (attempt===2 || (error as {code?:string}).code!=='VERSION_CONFLICT') throw error;
                snapshot=await read();
            }
        }
    } catch(error) {
        if (!['STALE_REPLY','NOT_FOUND'].includes((error as {code?:string}).code??'')) throw error;
    }
    if (linked && data.onSaved) await notifySaved(entry, data, plugin, mediaId).catch(report);
    await control(entry.id,'ack');
}

async function notifySaved(entry:Entry,data:Binding,plugin:InstalledPlugin,mediaId:string) {
    const {invokeNativePlugin}=await import('./host');
    const loaded=await resolveRoute(await readChat(data.route.chatId),data.route);
    if (loaded.path.some(node=>sameMessageRef(messageRef(node),data.reply))) {
        const input={id:entry.id,key:`media:${entry.id}`,route:data.route,target:data.reply,payload:{backgroundMedia:{jobId:entry.id,mediaId},data:data.onSaved}};
        const view:StoryView={path:loaded.path,route:data.route,busy:false,ref:{...data.route,head:messageRef(loaded.path.at(-1)!),revision:loaded.version.revision}};
        await invokeNativePlugin({mode:'job',plugin,id:input.id,input,view,target:data.reply});
    }
}

const watchers=new Set<()=>void>();
function watchProgress(ms:number,signal:AbortSignal) {
    signal.throwIfAborted();
    return new Promise<void>((resolve,reject)=>{
        const cleanup=()=>{clearTimeout(timer);watchers.delete(wake);signal.removeEventListener('abort',cancel);};
        const wake=()=>{cleanup();resolve();};
        const cancel=()=>{cleanup();reject(signal.reason);};
        const timer=setTimeout(wake,ms);
        watchers.add(wake);signal.addEventListener('abort',cancel,{once:true});
    });
}

let processing:Promise<void>|undefined, pending=false;
const report=()=>recordDiagnostic('插件','回填后台媒体','失败',{code:'MEDIA_IMPORT_FAILED'});
export function syncBackgroundMedia() {
    if (!androidGenerationAvailable() || document.hidden) return;
    pending=true;
    processing??=(async()=>{
        while(pending && !document.hidden) {
            pending=false;
            await initializeNativePlugins();
            const plugins=new Map(activePlugins().map(plugin=>[mediaIdentity(plugin),plugin]));
            for(const entry of await manifest()) {
                if(document.hidden)break;
                if(transient(entry)) continue;
                const plugin=plugins.get(entry.binding.owner);
                if(!plugin) continue;
                await importOne(entry,plugin,await loadPluginPackage(plugin)).catch(report);
            }
        }
    })().catch(report).finally(()=>{processing=undefined;});
    return processing;
}

export async function observeBackgroundMedia() {
    if (!androidGenerationAvailable()) return;
    await Promise.all([
        listen('tipsy-media-queue',()=>{for(const wake of watchers)wake();syncBackgroundMedia();}),
        listen('tipsy-media-protection-denied',()=>recordDiagnostic('生成','后台运行保护','失败',{code:'FGS_START_DENIED',stage:'启动媒体队列前台服务'})),
    ]);
    window.addEventListener('focus',syncBackgroundMedia);
    document.addEventListener('visibilitychange',syncBackgroundMedia);
    window.addEventListener('tipsy-branch-operations-idle',syncBackgroundMedia);
    window.addEventListener('tipsy-sync-runtime-ready',syncBackgroundMedia);
    nativePluginStore.subscribe(syncBackgroundMedia);
    let wasBusy=nativeStoryBusy();
    watchStory(()=>{const busy=nativeStoryBusy();if(wasBusy && !busy)syncBackgroundMedia();wasBusy=busy;});
    syncBackgroundMedia();
}
