import type { AttachmentContext, Json } from '../../../packages/plugin-sdk/index.js';
import { connectionChoices } from './connections';
import { loadPluginDevice, type InstalledPlugin } from './catalog';
import { messageRef, settled, type StoryView } from './story-port';
import { participants, visualSources } from './media-ref';
import { resolveContentMode } from '../../../packages/plugin-sdk/lumina-content';
import { previousAttachment } from './attachment-record';
import { LUMINA_PLUGIN_ID } from './lumina-profile';

export async function attachmentContext(plugin:InstalledPlugin,view:StoryView,author:unknown[]):Promise<AttachmentContext> {
    const [device,choices,sources]=await Promise.all([loadPluginDevice(plugin),connectionChoices(false,plugin.manifest.id),visualSources(resolveContentMode(plugin.manifest.id===LUMINA_PLUGIN_ID && plugin.settings.nsfw_mode))]);
    const route=view.storage?.[plugin.manifest.id],today=new Date();
    let prior:Json|null=null;
    const recentAssistantFloors:number[]=[],availableMessages:AttachmentContext['availableMessages']=[];
    for(const node of view.path){
        if(node.isHidden || !settled(node))continue;
        const ref=messageRef(node);availableMessages.push(ref);
        if(node.role==='assistant'){recentAssistantFloors.push(node.floor);prior=previousAttachment(node,ref,plugin)??prior;}
    }
    const visible=view.path.filter(node=>!node.isHidden);
    return {turn:crypto.randomUUID(),day:`${today.getFullYear()}-${today.getMonth()+1}-${today.getDate()}`,settings:plugin.settings,connections:choices.filter(item=>plugin.access?.connections.includes(item.id)),device:device.bucket.owner===plugin.fingerprint?device.bucket.values:{},route:route?.owner===plugin.fingerprint?route.values:{},
        participants:participants(),sources:{characterId:sources.characterId,people:sources.people,characters:sources.characters,gallery:sources.gallery},
        recentText:visible.slice(-8).map(node=>node.content).join('\n'),latestUserText:[...visible].reverse().find(node=>node.role==='user')?.content??'',previousText:visible.at(-2)?.content.slice(-1200)??'',author,prior,recentAssistantFloors:recentAssistantFloors.slice(-3),availableMessages};
}
