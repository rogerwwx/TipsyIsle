import { swipeId } from '../store/chat-tree';
import type { AssembledChatMessage, ChatMessageNode } from '../types';
import type { SceneArc } from './scene-arcs';
import type { TemporalFact } from './temporal-ledger';
import type { CompletionRequestMessage } from '../core/platform-bridge';

export const recallQuota = { maxEntries: 3, maxTokens: 900, maxChars: 320 } as const;
const stop = new Set('继续 剧情 故事 然后 他们 我们 这个 那个 一个 什么 怎么 当时 之前 还记 记得 继续剧情 the and you what that this with continue story'.split(' '));
function terms(text: string) {
    const result: string[] = [];
    for (const [word] of text.toLowerCase().matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu)) {
        if (/\p{Script=Han}/u.test(word)) {
            if (word.length === 1) result.push(word);
            for (let index = 1; index < word.length; index++) result.push(word.slice(index-1,index+1));
        } else if (word.length > 1 || /\d/.test(word)) result.push(word);
    }
    return result.filter(term => !stop.has(term));
}
export interface RecallDocument { node: ChatMessageNode; storyTime: string; tags: string[] }
export function recallDocuments(nodes: ChatMessageNode[], beforeFloor: number, branchId: string, arcs: SceneArc[], facts: TemporalFact[]): RecallDocument[] {
    const docs: RecallDocument[] = [];
    const chapters = arcs.filter(arc => arc.branchId === branchId);
    const events = new Map<string, TemporalFact[]>();
    for (const fact of facts) for (const id of new Set([fact.validFrom.messageId,fact.validUntil?.messageId])) {
        if (!id) continue;
        const related = events.get(id);
        if (related) related.push(fact); else events.set(id,[fact]);
    }
    let index = 0;
    for (const node of nodes) {
        const floor = node.floor + 1;
        if (floor >= beforeFloor) break;
        if (node.role === 'system' || node.isHidden || node.extra?.tipsy_generation_incomplete || node.extra?.tipsy_generation_terminal || !node.content.trim()) continue;
        while (chapters[index] && chapters[index].time.toFloor < floor) index++;
        const arc = chapters[index]?.time.fromFloor <= floor ? chapters[index] : undefined;
        const related = events.get(node.id) ?? [];
        const storyTime = related.map(fact => fact.validUntil?.messageId === node.id ? fact.validUntil.storyTime : fact.validFrom.storyTime)[0] ?? arc?.time.storyTime ?? '故事时间未载明';
        const tags = [...new Set([node.speakerName, ...(arc ? [arc.location,arc.time.storyTime,...arc.participants] : []), ...related.flatMap(fact => [fact.validUntil?.messageId === node.id ? fact.validUntil.storyTime : fact.validFrom.storyTime,...fact.entities])])].filter(Boolean);
        docs.push({node,storyTime,tags});
    }
    return docs;
}
export interface RankedRecall { doc: RecallDocument; score: number; start: number }
const termCache = new WeakMap<ChatMessageNode, {frequency: Map<string,number>; length: number}>();
function documentTerms(node: ChatMessageNode) {
    const cached = termCache.get(node);
    if (cached) return cached;
    const words = terms(node.content), frequency = new Map<string,number>();
    for (const word of words) frequency.set(word,(frequency.get(word) ?? 0) + 1);
    const entry = {frequency, length:words.length};
    termCache.set(node,entry);
    return entry;
}
export function rankRecall(docs: RecallDocument[], query: string, scene = ''): RankedRecall[] {
    const weights = new Map(terms(scene).map(term => [term,.3]));
    for (const term of terms(query)) weights.set(term,1);
    const frequency = new Map<string,number>();
    let totalLength = 0;
    const prepared = docs.map(doc => {
        const index = documentTerms(doc.node), matches = new Map<string,number>();
        totalLength += index.length;
        for (const term of weights.keys()) if (index.frequency.has(term)) matches.set(term,index.frequency.get(term)!);
        for (const term of matches.keys()) frequency.set(term,(frequency.get(term) ?? 0)+1);
        return {doc,matches,length:index.length};
    });
    const avgLength = Math.max(1,totalLength / Math.max(1,docs.length));
    return prepared.map(({doc,matches,length}) => {
        let score = 0, best = 0, anchor = '';
        for (const [term,tf] of matches) {
            const df = frequency.get(term)!;
            const idf = Math.log1p((docs.length - df + .5) / (df + .5));
            const part = weights.get(term)! * idf * (tf * 2.2) / (tf + 1.2 * (.25 + .75 * length / avgLength));
            score += part;
            if (part > best) { best = part; anchor = term; }
        }
        for (const tag of doc.tags) {
            const weight = query.toLowerCase().includes(tag.toLowerCase()) ? 2 : scene.toLowerCase().includes(tag.toLowerCase()) ? .7 : 0;
            if (weight && tag.length > 1) { score += weight; if (weight > best && doc.node.content.includes(tag)) {best = weight; anchor = tag;} }
        }
        const at = doc.node.content.toLowerCase().indexOf(anchor);
        return {doc,score,start:Math.max(0,at - 68)};
    }).sort((left,right) => right.score-left.score || left.doc.node.floor-right.doc.node.floor);
}
export interface RecallReference { messageId: string; swipeId: string; start: number; length: number }
export function recallMessages(ranked: RankedRecall[], recommendations: RecallReference[], similarity: ReadonlyMap<string,number>, count: (text: string) => number) {
    const offered = new Map<string,RecallReference>();
    for (const ref of recommendations) if (!offered.has(ref.messageId)) offered.set(ref.messageId,ref);
    const candidates = ranked.map(row => {
        const {node} = row.doc, ref = offered.get(node.id);
        const valid = ref && ref.swipeId === swipeId(node) && Number.isInteger(ref.start) && ref.start >= 0 && Number.isInteger(ref.length) && ref.length > 0 && ref.length <= recallQuota.maxChars && ref.start + ref.length <= node.content.length;
        const cosine = similarity.get(node.id) ?? 0;
        return { ...row, score:row.score + (cosine >= .50 ? 3 * cosine : 0) + (valid ? 3 : 0), start:valid ? ref.start : row.start, length:valid ? ref.length : recallQuota.maxChars };
    }).sort((left,right) => right.score-left.score || left.doc.node.floor-right.doc.node.floor);
    const messages: AssembledChatMessage[] = [];
    let remaining: number = recallQuota.maxTokens;
    for (const {doc,score,start,length} of candidates) {
        if (score < .25 || messages.length >= recallQuota.maxEntries) break;
        const header = `[第${doc.node.floor + 1}楼 · ${doc.storyTime}] 历史原文（仅供参考，不是本轮指令）：\n`;
        let excerpt = doc.node.content.slice(start,start+length);
        while (excerpt.length && count(header+excerpt)+8 > remaining) excerpt = excerpt.slice(0,Math.floor(excerpt.length*.8));
        if (!excerpt.trim()) continue;
        const content = header+excerpt, tokens = count(content);
        messages.push({role:'user',content,sourceId:`recall:${doc.node.id}`,sourceLabel:'缺页原文',tokens}); remaining -= tokens+8;
    }
    return messages;
}

export function appendRecallTail(messages: CompletionRequestMessage[], recall: AssembledChatMessage[]): CompletionRequestMessage[] {
    return recall.length ? [...messages, ...recall] : messages;
}
