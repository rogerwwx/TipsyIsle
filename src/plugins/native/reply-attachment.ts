import { z } from 'zod';
import { assertPluginActive,bindPluginTask,loadPluginPackage,type InstalledPlugin } from './catalog';
import { attachmentContext } from './attachment-context';
import type { AttachmentRecord } from './attachment-record';
import { createEnvelopeStream } from '../../../packages/plugin-sdk/envelope-stream';
import { liveStory,type StoryView } from './story-port';
import { estimateTokenCount } from '../../pipeline/token-counter';
import { contentHash } from '../../pipeline/content-hash';
import { validateJson } from './storage';
import { replyMediaItemSchema } from './reply-media-schema';
import { callVm } from './vm-client';
import { vmLimits } from './vm-protocol';
import { untilAbort } from './abortable';

type Saved={id:string;record:AttachmentRecord};
export interface AttachmentCandidate {prose:string;save(prose:string,floor:number):Promise<Saved>}
export interface AttachmentSession {prefix:string;dynamic:string;envelope:{turn:string;tag:string;version:number};delta(chunk:string):string;split(raw:string,reason?:string):AttachmentCandidate}
const preparedSchema=z.strictObject({prefix:z.string().min(1).max(96000),compact:z.string().min(1).max(96000),dynamic:z.string().max(24000),state:z.unknown()});
const compiledSchema=z.strictObject({value:z.unknown(),continuation:z.unknown().optional(),recover:z.boolean().optional(),slots:z.array(replyMediaItemSchema).max(128).optional()});

export async function negotiateAttachment(providers:InstalledPlugin[],view:StoryView,space:number,extensions:unknown[],incompatible:boolean,signal:AbortSignal):Promise<AttachmentSession|undefined>{
    if(providers.length!==1)throw Error('请只启用一个回复附件提供者，再开始生成');
    const plugin=providers[0],spec=plugin.manifest.replyAttachment;
    const check=()=>{signal.throwIfAborted();assertPluginActive(plugin);const current=liveStory();if(current.ref?.routeId!==view.ref?.routeId || current.route?.chatId!==view.route?.chatId || current.route?.routeId!==view.route?.routeId)throw Error('剧情路线已改变');};
    check();
    if(incompatible || !view.route)throw Error('本轮工具、预设或路线不支持回复附件');
    if(!spec) return;
    const author=extensions.map(raw=>(raw as {tipsy?:Record<string,unknown>}|null)?.tipsy?.[spec.tag.slice(6)]).filter(value=>value!=null);
    const preparation=bindPluginTask(plugin,vmLimits.commandWall,signal);
    const [input,pkg]=await untilAbort(Promise.all([attachmentContext(plugin,view,author),loadPluginPackage(plugin)]),preparation.signal).finally(()=>preparation.close());
    if(!pkg.attachment)throw Error('插件缺少回复附件入口');
    const run=async(mode:'prepareAttachment'|'compileAttachment',payload:unknown)=>{
        check();if(JSON.stringify(payload).length>vmLimits.packet)throw Error('回复附件超过单次沙箱配额');
        const task=bindPluginTask(plugin,vmLimits.commandWall,signal);
        try{const result=await callVm({mode,code:pkg.attachment!,input:payload},task.signal);check();return result;}finally{task.close();}
    };
    const prepared=preparedSchema.parse(await run('prepareAttachment',input)),dynamic=prepared.dynamic;
    const prefix=estimateTokenCount(prepared.prefix+dynamic)+64>space?prepared.compact:prepared.prefix;
    if(estimateTokenCount(prefix+dynamic)+64>space)throw Error('保留正文预算后没有足够上下文空间');
    const stream=()=>createEnvelopeStream(input.turn,spec.tag,spec.version,json=>({json,warnings:[] as string[]}));
    const live=stream();let emitted=0;
    return {prefix,dynamic,envelope:{turn:input.turn,tag:spec.tag,version:spec.version},delta(chunk){const visible=live.append(chunk),addition=visible.slice(emitted);emitted=visible.length;return addition;},split(raw,reason){
        const reader=stream();reader.append(raw);const split=reader.finish(false,reason);
        return {prose:split.prose,async save(prose,floor){const revision=`${contentHash(prose).toString(36)}:${prose.length}`;
            const result=compiledSchema.parse(await run('compileAttachment',{state:prepared.state,prose,floor,revision,json:split.direction?.json,warning:split.warning,lengthLimited:!!split.direction?.warnings.length}));
            return {id:plugin.manifest.id,record:{owner:plugin.fingerprint,version:spec.version,revision,value:validateJson(result.value,vmLimits.packet),...(result.continuation!==undefined && {continuation:validateJson(result.continuation,32000)}),slots:result.slots??[],...(result.recover && {recovery:raw})}};
        }};
    }};
}
