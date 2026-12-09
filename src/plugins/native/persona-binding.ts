import { enqueuePersistentOperation } from '../../store/persistence';
import { platformStorage } from '../../core/platform-bridge';
import { z } from 'zod';
import { personaImageSlot } from './profile-extensions';
import { runProfileHook } from './profile-hook';
import { applyPluginPatch } from './storage';
import { assertPluginActive, deviceKey, loadPluginDevice, loadPluginPackage, readPluginBucket, rememberPluginDevice, type InstalledPlugin } from './catalog';
import { mediaIdentity, mediaRpc, saveMedia, validateImageFile } from './media';
function verifySlot(plugin:InstalledPlugin,id:string){
    assertPluginActive(plugin);
    if(!personaImageSlot(plugin) || !id || !['media.manage','storage.device','ui.surface'].every(grant=>plugin.grants.some(value=>value===grant))) throw Error('请先启用并授权此插件的资料图片扩展。');
}

export async function readPersonaImage(plugin:InstalledPlugin,id:string,name:string,signal:AbortSignal){
    verifySlot(plugin,id);
    const device=await loadPluginDevice(plugin),pkg=await loadPluginPackage(plugin),bucket=await readPluginBucket(pkg,device.bucket,'device',signal);
    const result=await runProfileHook(plugin,'personaImage',{persona:{id,name},values:bucket.values},signal);
    verifySlot(plugin,id);signal.throwIfAborted();
    return z.strictObject({mediaId:z.uuid().nullable()}).parse(result).mediaId;
}

export async function bindPersonaFile(plugin:InstalledPlugin,id:string,name:string,file:File,check:()=>void){
    const verify=()=>{check();verifySlot(plugin,id);};
    verify();
    const mime = await validateImageFile(file);
    const owner=mediaIdentity(plugin), signal=new AbortController().signal;
    return enqueuePersistentOperation(async()=>{
        verify();const device=await loadPluginDevice(plugin),pkg=await loadPluginPackage(plugin),bucket=await readPluginBucket(pkg,device.bucket,'device',signal);
        const media=await saveMedia(owner,file.name,file.slice(0,file.size,mime));
        try {
            const result=await runProfileHook(plugin,'personaImage',{persona:{id,name},values:bucket.values,mediaId:media.id},signal);
            const {patch}=z.strictObject({patch:z.object({}).passthrough()}).parse(result);
            const after=await applyPluginPatch(bucket,patch,crypto.randomUUID());verify();
            const next={...device,bucket:after};await platformStorage.saveSnapshots({[deviceKey(plugin.manifest.id)]:next},false);rememberPluginDevice(plugin.manifest.id,next);
        } catch(error){await mediaRpc(owner,'remove',media.id,signal);throw error;}
    });
}
