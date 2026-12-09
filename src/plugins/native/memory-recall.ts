import { z } from 'zod';
import { recallQuota, type RecallDocument, type RecallReference } from '../../pipeline/episodic-recall';
import { activePlugins, assertPluginActive, errorMessage, reportPlugin } from './catalog';
import { liveStory, messageRef, sameMessageRef } from './story-port';
import { refSchema } from './edits';
import { invokeNativePlugin } from './host';

const candidates = z.array(z.strictObject({target:refSchema,start:z.number().int().nonnegative(),length:z.number().int().positive().max(recallQuota.maxChars)})).max(recallQuota.maxEntries);
export async function providerReferences(branchId: string, docs: RecallDocument[], query: string, beforeFloor: number, signal: AbortSignal): Promise<RecallReference[]> {
    const plugins = activePlugins().filter(plugin => plugin.manifest.pipeline?.includes('memoryRecall') && plugin.grants.includes('story.read') && plugin.grants.includes('generation.pipeline'));
    if (!plugins.length) return [];
    const view = liveStory(), route = view.route;
    if (!route || JSON.stringify([route.chatId,route.routeId]) !== branchId) return [];
    const scoped = { ...view, path: docs.map(doc => doc.node) };
    const allowed = new Map(docs.map(({node}) => [node.id,{ref:messageRef(node),length:node.content.length}]));
    return (await Promise.all(plugins.map(async plugin => {
        try {
            const result = await invokeNativePlugin({plugin,mode:'memoryRecall',id:crypto.randomUUID(),view:scoped,external:signal,input:{route,query,beforeFloor,...recallQuota}});
            assertPluginActive(plugin);
            return candidates.parse(result ?? []).flatMap(({target,start,length}) => {
                const source = allowed.get(target.messageId);
                return source && sameMessageRef(source.ref,target) && start + length <= source.length ? [{messageId:target.messageId,swipeId:target.swipeId,start,length}] : [];
            });
        } catch (error) { reportPlugin(plugin.manifest.id,'缺页原文召回','skipped',0,errorMessage(error)); return []; }
    }))).flat();
}
