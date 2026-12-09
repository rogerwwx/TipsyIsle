import { z } from 'zod';
import type { MediaLabelInput, MediaLabelRow } from '../../../packages/plugin-sdk/index.js';
import { mediaAttachment } from './attachment-record';
import { vmLimits } from './vm-protocol';
import { mediaRefSchema } from './image-protocol';
import { participants,visualSources } from './media-ref';
import { runProfileHook } from './profile-hook';
import { messageRef,type StoryView } from './story-port';
import { currentMediaTake,type MediaProjection } from './reply-media';
import type { InstalledPlugin } from './catalog';

const rows=z.array(z.object({key:z.string(),labels:z.array(z.object({id:z.string().min(1).max(480),name:z.string().min(1).max(480),image:mediaRefSchema.optional()})).max(64)}));
export async function describeMedia(view:StoryView,plugin:InstalledPlugin,slots:MediaProjection[],signal:AbortSignal,onError?:(error:unknown)=>void){
    const result=new Map<string,MediaLabelRow['labels']>();
    if(!plugin.manifest.mediaLabels || !['assets.read','story.read','story.history','storage.reply','storage.route','media.manage','ui.surface'].every(grant=>plugin.grants.some(value=>value===grant)))return result;
    const catalog=(await visualSources()).characters?.map(({name,aliases})=>({name,aliases}))??[];
    const people=participants().map(({id,name,role})=>({id,name,role}));
    const route=view.storage?.[plugin.manifest.id];
    const routeValues=route?.owner===plugin.fingerprint?route.values:{};
    const budget=vmLimits.packet-JSON.stringify({items:[],catalog,routeValues,participants:people}).length-8;
    let items:MediaLabelInput['items']=[],size=0;
    async function flush(){if(!items.length)return;signal.throwIfAborted();
        try{const keys=new Set(items.map(row=>row.key));for(const row of rows.parse(await runProfileHook(plugin,'mediaLabels',{items,catalog,routeValues,participants:people},signal)))if(keys.has(row.key))result.set(row.key,row.labels);}
        catch(error){signal.throwIfAborted();onError?.(error);}
        items=[];size=0;
    }
    for(const {node,key,item} of slots){const swipe=messageRef(node).swipeId,bucket=node.nativePluginReplies?.[swipe]?.[plugin.manifest.id],take=currentMediaTake(item);
        if(!take || bucket?.owner!==plugin.fingerprint)continue;
        const row={key,slotId:item.slotId,mediaId:take.id,values:bucket.values,...mediaAttachment(node,swipe,plugin,item.revision)};
        let bytes=JSON.stringify(row).length+1;
        if(bytes>budget){onError?.(Error('个别历史附件过大，已使用底片自身的记录识别角色。'));row.attachment=null;bytes=JSON.stringify(row).length+1;}
        if(bytes>budget)continue;
        if(items.length>=24 || size+bytes>budget)await flush();items.push(row);size+=bytes;
    }
    await flush();return result;
}
