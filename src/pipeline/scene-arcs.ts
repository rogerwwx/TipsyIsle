import { contentHash } from './content-hash';
import { swipeId } from '../store/chat-tree';
import type { ChatMessageNode } from '../types';

export interface SceneArc {
    factChanges?: import('./temporal-ledger').FactChange[];
    id: string;
    branchId: string;
    previousId: string | null;
    revision: string;
    time: { storyTime: string; fromFloor: number; toFloor: number; upToMessageId: string; swipeId: string };
    location: string;
    participants: string[];
    summary: string;
    verbatimQuotes: Array<{ speaker: string; floor: number; quote: string }>;
    frozen: true;
    createdAt: number;
}

export function sceneRevision(nodes: ChatMessageNode[]) {
    return contentHash(JSON.stringify(nodes.map(node => [node.floor, node.id, swipeId(node), node.role, node.speakerName, node.content]))).toString(36);
}

export function validArcs(branchId: string, nodes: ChatMessageNode[], retired = new Set<string>()) {
    const arcs: SceneArc[] = [];
    let start = 0;
    for (const [index, node] of nodes.entries()) {
        const candidates = node.sceneArcs?.filter(arc => !retired.has(arc.id) && arc.frozen && arc.branchId === branchId && arc.previousId === (arcs.at(-1)?.id ?? null)
            && arc.time.fromFloor === nodes[start].floor + 1 && arc.time.toFloor === node.floor + 1
            && arc.time.upToMessageId === node.id && arc.time.swipeId === swipeId(node));
        if (!candidates?.length) continue;
        const revision = sceneRevision(nodes.slice(start, index + 1));
        const valid = candidates.find(arc => arc.revision === revision);
        if (valid) { arcs.push(valid); start = index + 1; }
    }
    return arcs;
}

export function arcMessage(arc: SceneArc) {
    const { storyTime, fromFloor, toFloor } = arc.time;
    return `[场景卷宗 · 第${fromFloor}–${toFloor}楼 · ${storyTime}]\n${arc.location}｜${arc.participants.join('、')}\n${arc.summary}\n${arc.verbatimQuotes.map(item => `[第${item.floor}楼 · ${item.speaker}] ${item.quote}`).join('\n')}`;
}

export function watermarks(high: unknown, low: unknown) {
    const upper = Number(high ?? 75), lower = Number(low ?? 45);
    if (!(lower > 0 && upper < 100 && lower < upper)) throw new Error('归档水位必须满足：0 < 低水位 < 高水位 < 100。');
    return { high: upper / 100, low: lower / 100 };
}
export function archiveNeeded(used: number, available: number, marks: ReturnType<typeof watermarks>, continuing: boolean) {
    return available > 0 && (continuing ? used > available * marks.low : used >= available * marks.high);
}

export function freezeScene(raw: unknown, nodes: ChatMessageNode[], branchId: string, previousId: string | null, requireNextScene = true, hasEvidence = (node:ChatMessageNode, quote:string)=>node.content.includes(quote)): SceneArc | undefined {
    if (raw === null) return;
    const fail = (): never => { throw new Error('摘要模型未返回完整场景、有效楼层与一至三条可核对的原话；未归档。'); };
    if (!raw || typeof raw !== 'object') return fail();
    const scene = raw as Record<string, unknown>;
    const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : fail();
    const end = nodes.findIndex(node => node.floor + 1 === scene.toFloor);
    if (end < 0 || (requireNextScene && end >= nodes.length - 1) || !Array.isArray(scene.participants) || !scene.participants.length || scene.participants.length > 24
        || !Array.isArray(scene.verbatimQuotes) || scene.verbatimQuotes.length < 1 || scene.verbatimQuotes.length > 3) return fail();
    const covered = nodes.slice(0, end + 1), last = nodes[end];
    const quotes = scene.verbatimQuotes.map(item => {
        const source = covered.find(node => node.floor + 1 === item?.floor);
        const quote = text(item?.quote, 240);
        if (!source || !hasEvidence(source,quote)) return fail();
        return { speaker: text(item.speaker, 80), floor: source.floor + 1, quote };
    });
    if (new Set(quotes.map(item => item.quote)).size !== quotes.length) return fail();
    return { id: crypto.randomUUID(), branchId, previousId, frozen: true, createdAt: Date.now(), revision: sceneRevision(covered),
        time: { storyTime: text(scene.storyTime, 120), fromFloor: nodes[0].floor + 1, toFloor: last.floor + 1, upToMessageId: last.id, swipeId: swipeId(last) },
        location: text(scene.location, 120), participants: scene.participants.map(name => text(name, 80)), summary: text(scene.summary, 300), verbatimQuotes: quotes };
}
