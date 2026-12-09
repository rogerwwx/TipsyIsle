import { z } from 'zod';
import type { MediaAction, ReplyMediaItem } from '../../../packages/plugin-sdk/index.js';
import type { ChatMessageNode } from '../../types';
import { activePlugins, type InstalledPlugin } from './catalog';
import { invokeNativePlugin } from './host';
import { latentFilm, removeLatentSlot } from './latent-film';
import { LUMINA_PLUGIN_ID } from './lumina-profile';
import { attachmentRecord } from './attachment-record';
import { confirmFilmRemoval } from './confirm-film-removal';
import { cueSchema, replyMediaItemSchema } from './reply-media-schema';
import { assertCurrentStory, commitPluginStory, liveStory, messageRef, replyBuckets, settled } from './story-port';

export { cueSchema, replyMediaItemSchema, smallSurfaceId, surfaceActionSchema, tintSchema } from './reply-media-schema';

export interface MediaProjection {
    key: string;
    node: ChatMessageNode;
    plugin: InstalledPlugin;
    item: ReplyMediaItem;
    sceneGroup?: string;
    waiting?: boolean;
    cue?: z.infer<typeof cueSchema>;
}

export function currentMediaTake(item: ReplyMediaItem) {
    const takes = item.takes ?? [];
    return takes[Math.min(item.activeTake ?? 0, takes.length - 1)];
}

function imageMenuItem(item: ReplyMediaItem, plugin: InstalledPlugin, node: ChatMessageNode): ReplyMediaItem {
    if (!settled(node) || item.status !== 'ready' || !currentMediaTake(item) || !plugin.grants.includes('ui.panel')) return item;
    const receipts = node.nativePluginReplies?.[messageRef(node).swipeId]?.[plugin.manifest.id]?.values.inlineReferenceReceipts as Record<string, { reviewable?: boolean }> | undefined;
    const actions = (plugin.manifest.commands ?? []).flatMap(command => command.location === 'message' && command.replyMediaLabel && (!command.role || command.role === node.role)
        && (plugin.manifest.id !== 'dev.tipsy-isle.lumina-director' || command.id !== 'bind-combo' || receipts?.[currentMediaTake(item)!.id]?.reviewable === true)
        ? [{ id: command.id, commandId: command.id, label: command.replyMediaLabel, kind: 'command' as const }]
        : []);
    return actions.length ? { ...item, actions: [...(item.actions ?? []).filter(action => !actions.some(extra => extra.id === action.id)), ...actions] } : item;
}

function sanitizeRawMediaItem(raw: unknown): unknown {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
    const obj = raw as Record<string, unknown>;
    const next: Record<string, unknown> = { ...obj };
    if (typeof next.label === 'string' && next.label.length > 160) {
        next.label = next.label.slice(0, 160);
    }
    if (typeof next.subtitle === 'string') {
        const trimmed = next.subtitle.slice(0, 120);
        if (trimmed) next.subtitle = trimmed;
        else delete next.subtitle;
    }
    if (Array.isArray(next.takes)) {
        next.takes = next.takes.slice(0, 64).map((take) => {
            if (!take || typeof take !== 'object' || Array.isArray(take)) return take;
            const copy: Record<string, unknown> = { ...(take as Record<string, unknown>) };
            if (typeof copy.prompt === 'string' && copy.prompt.length > 4000) {
                copy.prompt = copy.prompt.slice(0, 4000);
            }
            if (copy.seed !== undefined) {
                if (typeof copy.seed === 'number' && Number.isFinite(copy.seed)) {
                    copy.seed = Math.trunc(copy.seed);
                } else {
                    delete copy.seed;
                }
            }
            return copy;
        });
    }
    return next;
}

function applyLuminaPlanSlots(slots: MediaProjection[], node: ChatMessageNode, plugin: InstalledPlugin, ref: ReturnType<typeof messageRef>, markers: unknown) {
    const saved = node.luminaDirections?.[ref.swipeId];
    const frames = saved && saved.owner === plugin.fingerprint && saved.plan.revision === ref.revision ? saved.plan.frames : [];
    for (const frame of frames) {
        const slotId = `inline-${frame.index}`;
        const existing = slots.find(slot => slot.item.slotId === slotId);
        if (existing) {
            if (existing.item.group === undefined && frame.group) existing.item = { ...existing.item, group: frame.group };
            continue;
        }
        if (frame.state !== 'queued' || !frame.request || (markers && typeof markers === 'object' && `${ref.revision}/${frame.index}` in markers)) continue;
        slots.push({key:JSON.stringify([node.id, ref.swipeId, plugin.manifest.id, slotId]), node, plugin, waiting:true,
            item:{slotId, group:frame.group, revision:ref.revision, label:frame.anchor, status:'developing', aspectRatio:frame.request.aspectRatio ?? '3:2', anchor:{kind:'paragraph', index:frame.paragraph ?? 0, excerpt:frame.anchor}}});
    }
    const order = (slot:MediaProjection) => Number(/^(?:inline|shot)-(\d+)$/.exec(slot.item.slotId)?.[1] ?? Number.MAX_SAFE_INTEGER);
    slots.sort((left,right) => order(left)-order(right));
}

export function projectMedia(node: ChatMessageNode):MediaProjection[]{return projectFloorMedia(node);}
export function projectFloorMedia(node: ChatMessageNode, archiveOwner?:string): MediaProjection[] {
    const ref = messageRef(node);
    const buckets = node.nativePluginReplies?.[ref.swipeId];
    return activePlugins().flatMap<MediaProjection>((plugin) => {
        const bucket = buckets?.[plugin.manifest.id];
        if(archiveOwner && archiveOwner!==plugin.manifest.id)return [];
        if (!plugin.grants.includes('media.manage') || !plugin.grants.includes('ui.surface')) return [];
        const pendingItems = latentFilm.getState().items.filter(
            (old) =>
                old.message === node.id &&
                old.swipe === ref.swipeId &&
                old.owner === plugin.manifest.id &&
                old.digest === plugin.digest,
        );
        const ownerMatches = !!bucket && bucket.owner === plugin.fingerprint;
        const cue = ownerMatches && plugin.grants.includes('ui.stage')
            ? cueSchema.safeParse(bucket.values.stage).data
            : undefined;
        const settledItems: MediaProjection[] = [];
        if (ownerMatches && Array.isArray(bucket.values.replyMedia)) {
            const visibleLimit=archiveOwner?128:plugin.manifest.replyAttachment?64:8;
            for (const rawEntry of bucket.values.replyMedia.slice(0,visibleLimit)) {
                const parsed = replyMediaItemSchema.safeParse(sanitizeRawMediaItem(rawEntry));
                if (!parsed.success) continue;
                const item = imageMenuItem(parsed.data, plugin, node);
                settledItems.push({
                    key: JSON.stringify([node.id, ref.swipeId, plugin.manifest.id, item.slotId]),
                    node,
                    plugin,
                    item,
                    cue,
                });
            }
        }
        const settledSlotIds = new Set(settledItems.map((entry) => entry.item.slotId));
        for (const pending of pendingItems) {
            if (!settledSlotIds.has(pending.item.slotId)) {
                settledItems.push({
                    key: JSON.stringify([node.id, ref.swipeId, plugin.manifest.id, pending.item.slotId]),
                    node,
                    plugin,
                    item: pending.item,
                    cue,
                });
            }
        }
        const attachment=attachmentRecord(node,ref,plugin);
        if(attachment){
            const order=new Map(attachment.slots.map((item,index)=>[item.slotId,index]));
            const dismissed=ownerMatches && Array.isArray(bucket.values.dismissedAttachmentSlots)?bucket.values.dismissedAttachmentSlots:[];
            for(const item of attachment.slots)if(!settledItems.some(slot=>slot.item.slotId===item.slotId) && !dismissed.includes(`${ref.revision}/${item.slotId}`))settledItems.push({key:JSON.stringify([node.id,ref.swipeId,plugin.manifest.id,item.slotId]),node,plugin,item,waiting:true});
            settledItems.sort((left,right)=>(order.get(left.item.slotId)??Infinity)-(order.get(right.item.slotId)??Infinity));
        }else if (plugin.manifest.id === LUMINA_PLUGIN_ID) applyLuminaPlanSlots(settledItems, node, plugin, ref, ownerMatches ? bucket.values.inlineMarkers : undefined);
        for (const slot of settledItems) {
            const { group, presentation, revision } = slot.item;
            if (group && presentation !== 'bookmark' && (!revision || revision === ref.revision)) {
                slot.sceneGroup = JSON.stringify([plugin.manifest.id, plugin.fingerprint, node.id, ref.swipeId, ref.revision, group]);
            }
        }
        return settledItems;
    });
}

export function resolveActiveStage(nodes: ChatMessageNode[], activeIndex: number): MediaProjection | undefined {
    if (!nodes.length) return undefined;
    const start = Math.min(Math.max(0, activeIndex), nodes.length - 1);
    for (let index = start; index >= 0; index--) {
        const hit = projectMedia(nodes[index]).find((slot) => slot.cue !== undefined);
        if (hit) return hit;
    }
    return undefined;
}

export function canDeleteFilm(plugin: InstalledPlugin, item: ReplyMediaItem) {
    return plugin.manifest.id === LUMINA_PLUGIN_ID && (item.status === 'ready' || item.status === 'failed');
}

export async function dispatchMediaAction(slot: MediaProjection, action: MediaAction['action'] | 'delete', customId?: string) {
    const view = liveStory();
    const target = messageRef(slot.node);
    const current = view.path.find((node) => node.id === target.messageId);
    if (!current || !projectFloorMedia(current,slot.plugin.manifest.id).some((item) => item.key === slot.key) || messageRef(current).revision !== target.revision) {
        throw new Error('插图所属回复已改变');
    }
    if (action === 'delete') {
        const plugin = slot.plugin, id = plugin.manifest.id;
        const before = replyBuckets(view, target)?.[id];
        const check = () => {
            const now = liveStory(); assertCurrentStory(view, now);
            const node = now.path.find(item => item.id === target.messageId);
            const fresh = node && projectMedia(node).find(item => item.key === slot.key);
            if (!fresh || fresh.plugin.digest !== plugin.digest || !canDeleteFilm(fresh.plugin, fresh.item) || fresh.item.status !== slot.item.status || currentMediaTake(fresh.item)?.id !== currentMediaTake(slot.item)?.id) throw new Error('这张插图已改变，请重新打开菜单');
        };
        check();
        if (!await confirmFilmRemoval()) return;
        check();
        const raw = before?.values.replyMedia;
        const matches = (value: unknown) => !!value && typeof value === 'object' && 'slotId' in value && value.slotId === slot.item.slotId;
        if (before?.owner === plugin.fingerprint && Array.isArray(raw) && raw.some(matches)) {
            const remaining = raw.filter(item => !matches(item));
            const values: typeof before.values = { ...before.values, replyMedia: remaining };
            if(attachmentRecord(current,target,plugin)?.slots.some(item=>item.slotId===slot.item.slotId))values.dismissedAttachmentSlots=[...new Set([...(Array.isArray(values.dismissedAttachmentSlots)?values.dismissedAttachmentSlots:[]),`${target.revision}/${slot.item.slotId}`])].slice(-128);
            if (values.inlineReferenceReceipts && typeof values.inlineReferenceReceipts === 'object' && !Array.isArray(values.inlineReferenceReceipts)) {
                const activeIds = new Set(remaining.flatMap(item => replyMediaItemSchema.safeParse(sanitizeRawMediaItem(item)).data?.takes?.map(take => take.id) ?? []));
                values.inlineReferenceReceipts = Object.fromEntries(Object.entries(values.inlineReferenceReceipts).filter(([takeId]) => activeIds.has(takeId)));
            }
            const backdrop = slot.cue?.backdropMediaId;
            if (backdrop && slot.item.takes?.some(take => take.id === backdrop) && !remaining.some(item => replyMediaItemSchema.safeParse(sanitizeRawMediaItem(item)).data?.takes?.some(take => take.id === backdrop))) delete values.stage;
            await commitPluginStory({ view, target, pluginId: id, reply: { before, after: { ...before, version: before.version + 1, values } }, check });
        }
        removeLatentSlot(target.messageId, target.swipeId, id, plugin.digest, slot.item.slotId);
        return;
    }
    await invokeNativePlugin({
        mode: 'mediaAction',
        id: crypto.randomUUID(),
        view,
        plugin: slot.plugin,
        target,
        input: { target, slotId: slot.item.slotId, action, ...(customId ? { customId } : {}) },
    });
}
