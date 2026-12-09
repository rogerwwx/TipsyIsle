import type { ChatMessageNode } from '../types';
import { contentHash } from './content-hash';
import { arcMessage, type SceneArc } from './scene-arcs';
import type { TemporalFact } from './temporal-ledger';

export interface VolumeSummary {
    id: string; frozen: true; branchId: string; upToMessageId: string; swipeId: string;
    fromFloor: number; toFloor: number; fromTime: string; toTime: string; arcIds: string[];
    revision: string; summary: string; milestones: string[];
}
function landmarks(arcs: SceneArc[], facts: TemporalFact[]) {
    return facts.filter(fact => fact.category === 'milestone' && fact.validFrom.floor >= arcs[0].time.fromFloor && fact.validFrom.floor <= arcs[arcs.length-1].time.toFloor)
        .map(fact => `[第${fact.validFrom.floor}楼·${fact.validFrom.storyTime}] ${fact.statement}`);
}
const signature = (arcs: SceneArc[], milestones: string[]) => contentHash(JSON.stringify([arcs.map(arc => [arc.id, arc.revision, arcMessage(arc)]), milestones])).toString(36);
export function validVolumes(nodes: ChatMessageNode[], arcs: SceneArc[], facts: TemporalFact[]) {
    const byId = new Map(nodes.map(node => [node.id,node]));
    const volumes: VolumeSummary[] = [];
    let start = 0;
    while (start + 4 <= arcs.length) {
        let found: VolumeSummary | undefined;
        for (let size = 4; size <= 6 && start + size <= arcs.length && !found; size++) {
            const group = arcs.slice(start, start + size), last = group[size-1];
            found = byId.get(last.time.upToMessageId)?.volumes?.find(volume => volume.frozen && volume.branchId === last.branchId && volume.swipeId === last.time.swipeId && volume.upToMessageId === last.time.upToMessageId
                && volume.arcIds.length === size && group.every((arc,index) => arc.id === volume.arcIds[index]) && volume.revision === signature(group, landmarks(group,facts)));
        }
        if (!found) break;
        volumes.push(found); start += found.arcIds.length;
    }
    return { volumes, loose: arcs.slice(start) };
}
export function volumeMessage(volume: VolumeSummary) {
    return `[卷级总纲 · 第${volume.fromFloor}–${volume.toFloor}楼 · ${volume.fromTime} → ${volume.toTime}]\n${[volume.summary,...volume.milestones].join('\n')}`;
}
export function nextVolume(loose: SceneArc[], volumes: VolumeSummary[], facts: TemporalFact[], available: number, count: (text: string) => number): VolumeSummary | undefined {
    if (loose.length < 4 || volumes.reduce((sum,item) => sum + count(volumeMessage(item)) + 8, 0) + loose.reduce((sum,arc) => sum + count(arcMessage(arc)) + 8, 0) <= Math.min(4800, Math.floor(available * .18))) return;
    const group = loose.slice(0,6), first = group[0], last = group[group.length-1], milestones = landmarks(group,facts);
    const summary = group.map(arc => {
        const sentences = arc.summary.match(/[^。！？.!?]+[。！？.!?]?/gu) ?? [arc.summary];
        const closing = sentences.at(-1)!;
        const synopsis = sentences.length === 1 ? sentences[0].slice(0,96) : sentences[0].slice(0,48) + closing.slice(-48);
        return `${arc.location}：${synopsis}`;
    }).join('\n');
    const volume: VolumeSummary = { id:crypto.randomUUID(), frozen:true, branchId:last.branchId, upToMessageId:last.time.upToMessageId, swipeId:last.time.swipeId,
        arcIds:group.map(arc => arc.id), revision:signature(group,milestones), fromFloor:first.time.fromFloor, toFloor:last.time.toFloor, fromTime:first.time.storyTime, toTime:last.time.storyTime, summary, milestones };
    if (count(volumeMessage(volume)) + 8 < group.reduce((sum,arc) => sum + count(arcMessage(arc)) + 8,0)) return volume;
}
