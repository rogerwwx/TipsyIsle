import { lte } from 'semver';
import type { InstalledPlugin } from './catalog';
import { LUMINA_PLUGIN_ID } from './lumina-profile';
import type { RouteAddress } from '../../../packages/plugin-sdk/index.js';

export const legacyProfile = (plugin: InstalledPlugin) => plugin.manifest.id === LUMINA_PLUGIN_ID && lte(plugin.manifest.version,'2.0.3');
export const personaImageSlot = (plugin: InstalledPlugin) => plugin.manifest.personaImage ?? (legacyProfile(plugin) ? {label:'参考图'} : undefined);
export const indexSlot = (plugin: InstalledPlugin) => plugin.manifest.referenceIndex ?? (legacyProfile(plugin) ? {commands:['actor-references','bind-reference'],version:1,partitionSetting:'nsfw_mode'} : undefined);
export const indexPartition = (plugin: InstalledPlugin) => {
    const field = indexSlot(plugin)?.partitionSetting;
    return field ? plugin.settings[field] ?? null : null;
};

export function indexStorageKeys(plugin:InstalledPlugin,route:RouteAddress){
    const version=indexSlot(plugin)!.version, partition=indexPartition(plugin);
    const legacy=plugin.manifest.id===LUMINA_PLUGIN_ID && version===1;
    const parts=legacy ? [plugin.fingerprint,route.chatId,route.routeId,partition===true || partition==='nsfw'?'nsfw':partition==='suggestive'?'suggestive':'sfw']
        : [plugin.manifest.id,plugin.fingerprint,route.chatId,route.routeId,partition];
    return {catalogKey:JSON.stringify(legacy?['catalog',...parts]:['reference-catalog',version,...parts]),rowKey:legacy?[1,...parts]:['reference-rows',version,...parts]};
}
