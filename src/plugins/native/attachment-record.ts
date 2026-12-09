import type { Json, MessageRef, ReplyMediaItem } from '../../../packages/plugin-sdk/index.js';
import type { InstalledPlugin } from './catalog';
import type { ChatMessageNode } from '../../types';
import { LUMINA_PLUGIN_ID } from './lumina-profile';
import type { LuminaPlan } from '../../../packages/plugin-sdk/lumina-plan';

export interface AttachmentRecord {owner:string; version:number; revision:string; value:Json; continuation?:Json; slots:ReplyMediaItem[]; recovery?:string}
export interface LegacyDirectionRecord {owner:string; plan:LuminaPlan; cast:Json[]; scheduledFloor?:number; recovery?:string}
export function mediaAttachment(node:ChatMessageNode,swipe:string,plugin:InstalledPlugin,revision?:string):{attachment:Json;continuation?:Json}{
    const record=node.nativeAttachments?.[swipe]?.[plugin.manifest.id];
    if(record?.owner===plugin.fingerprint && (!revision||record.revision===revision))return {attachment:record.value,continuation:record.continuation};
    const legacy=plugin.manifest.id===LUMINA_PLUGIN_ID?node.luminaDirections?.[swipe]:undefined;
    return {attachment:legacy?.owner===plugin.fingerprint && (!revision||legacy.plan.revision===revision)?{plan:legacy.plan,cast:legacy.cast} as unknown as Json:null};
}
export function attachmentProviders(plugins:InstalledPlugin[]){
    return plugins.filter(plugin=>{const spec=plugin.manifest.replyAttachment;
        return !!spec && plugin.settings[spec.modeSetting]===spec.modeValue && (!spec.enabledSetting || plugin.settings[spec.enabledSetting]!==false);});
}
export function attachmentRecord(node:ChatMessageNode,ref:MessageRef,plugin:InstalledPlugin){
    const record=node.nativeAttachments?.[ref.swipeId]?.[plugin.manifest.id];
    return record && plugin.manifest.replyAttachment && record.owner===plugin.fingerprint && record.revision===ref.revision && record.version===plugin.manifest.replyAttachment.version && Array.isArray(record.slots) ? record : undefined;
}
export function previousAttachment(node:ChatMessageNode,ref:MessageRef,plugin:InstalledPlugin):Json|null {
    const current=attachmentRecord(node,ref,plugin);
    if(current)return current.continuation??null;
    if(plugin.manifest.id!==LUMINA_PLUGIN_ID)return null;
    const legacy=node.luminaDirections?.[ref.swipeId];
    return legacy?.owner===plugin.fingerprint && legacy.plan.revision===ref.revision ? {cast:legacy.cast,scheduledFloor:legacy.scheduledFloor} as unknown as Json : null;
}
