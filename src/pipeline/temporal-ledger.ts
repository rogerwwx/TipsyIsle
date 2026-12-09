import { z } from 'zod';
import { swipeId } from '../store/chat-tree';
import type { AssembledChatMessage, ChatMessageNode } from '../types';
import { sceneRevision, type SceneArc } from './scene-arcs';

export const categories = ['promise', 'relationship', 'possession', 'secret', 'condition', 'milestone'] as const;
export const endings = ['fulfilled', 'superseded', 'invalidated'] as const;
const text = (max: number) => z.string().trim().min(1).max(max);
const when = { floor: z.number().int().positive(), storyTime: text(120) };
const details = { category: z.enum(categories), entities: z.array(text(80)).min(1).max(12), statement: text(320) };
const newFact = z.strictObject({ ...details, ...when });
const ending = { status: z.enum(endings), ...when, reason: text(200) };
const endingSchema = z.strictObject(ending);
const close = z.strictObject({ id: text(160), ...ending });
const extraction = z.strictObject({ add: z.array(newFact.extend({ end: endingSchema.optional(), supersedes:text(160).optional() })).max(24), close: z.array(close).max(24) });
type Anchor = { floor: number; storyTime: string; messageId: string };
export type FactDraft = z.infer<typeof newFact>;
export interface TemporalFact extends Pick<FactDraft, 'category' | 'statement' | 'entities'> {
    id: string; status: 'active' | typeof endings[number]; pinned?: boolean; supersedes?: string;
    validFrom: Anchor; validUntil?: Anchor & { reason: string };
}
export type FactChange = { kind: 'add'; fact: TemporalFact } | { kind: 'close'; id: string; status: typeof endings[number]; until: NonNullable<TemporalFact['validUntil']> };
export type ManualChange = { kind: 'add'; fact: TemporalFact } | { kind: 'edit'; id: string; fields: Pick<TemporalFact, 'category' | 'entities' | 'statement' | 'validFrom'> & Partial<Pick<TemporalFact, 'status' | 'validUntil'>> }
    | { kind: 'pin'; id: string; pinned: boolean } | { kind: 'remove'; id: string };
export type SceneFields = Pick<SceneArc, 'location' | 'participants' | 'summary' | 'verbatimQuotes'> & { storyTime: string };
export type LedgerAction = ManualChange | { kind: 'correct'; id: string; fields: SceneFields } | { kind: 'retire'; id: string };
export interface LedgerEntry {
    id: string; branchId: string; upToMessageId: string; swipeId: string; revision: string; action: LedgerAction;
}

function anchor(nodes: ChatMessageNode[], floor: number, storyTime: string): Anchor {
    const node = nodes.find(node => node.floor + 1 === floor);
    if (!node) throw new Error('事实楼层不在本段有效原文内。');
    return { floor, storyTime, messageId: node.id };
}
export function makeFact(input: FactDraft, nodes: ChatMessageNode[]): TemporalFact {
    const { category, entities, statement, floor, storyTime } = newFact.parse(input);
    return { id: crypto.randomUUID(), category, entities, statement, status: 'active', validFrom: anchor(nodes, floor, storyTime) };
}
export type FactEnding = z.infer<typeof endingSchema>;
export function resolveEnding(value: FactEnding | null, from: Anchor, nodes: ChatMessageNode[]): Pick<TemporalFact, 'status' | 'validUntil'> {
    if (!value) return { status: 'active', validUntil: undefined };
    const end = endingSchema.parse(value);
    if (end.floor < from.floor) throw new Error('结束楼层不能早于生效楼层。');
    return { status: end.status, validUntil: { ...anchor(nodes, end.floor, end.storyTime), reason: end.reason } };
}
export function extractChanges(raw: unknown, covered: ChatMessageNode[], known: TemporalFact[]): FactChange[] {
    const parsed = extraction.parse(raw);
    const active = new Map(known.filter(fact => fact.status === 'active').map(fact => [fact.id, fact]));
    const changes: FactChange[] = [];
    for (const update of parsed.close) {
        const old = active.get(update.id);
        if (!old || old.validFrom.floor > update.floor) throw new Error('事实迁移引用了无效记录或早于生效楼层。');
        active.delete(old.id);
        changes.push({ kind: 'close', id: old.id, status: update.status, until: { ...anchor(covered, update.floor, update.storyTime), reason: update.reason } });
    }
    const key = (fact: TemporalFact) => JSON.stringify([fact.category, [...fact.entities].sort(), fact.statement]);
    const seen = new Set([...active.values()].map(key));
    const replaced = new Map(parsed.close.filter(item=>item.status==='superseded').map(item=>[item.id,item.floor]));
    for (const { end, supersedes, ...draft } of parsed.add) {
        const fact = makeFact(draft, covered);
        if (seen.has(key(fact))) continue;
        if (supersedes && (replaced.get(supersedes) ?? Infinity) <= draft.floor) { fact.supersedes=supersedes; replaced.delete(supersedes); }
        changes.push({ kind: 'add', fact });
        if (end) {
            if (end.floor < draft.floor) throw new Error('事实不能在生效前结束。');
            changes.push({ kind: 'close', id: fact.id, status: end.status, until: { ...anchor(covered, end.floor, end.storyTime), reason: end.reason } });
        } else seen.add(key(fact));
    }
    return changes;
}
export function applyFactChange(facts: Map<string, TemporalFact>, action: FactChange | ManualChange) {
    if (action.kind === 'add') { facts.set(action.fact.id, action.fact); return; }
    const old = facts.get(action.id);
    if (!old) return;
    if (action.kind === 'remove') facts.delete(old.id);
    else if (action.kind === 'close' && old.status === 'active') facts.set(old.id, { ...old, status: action.status, validUntil: action.until });
    else if (action.kind === 'pin') facts.set(old.id, { ...old, pinned: action.pinned });
    else if (action.kind === 'edit') facts.set(old.id, { ...old, ...action.fields });
}
export function validLedgerEntries(branchId: string, nodes: ChatMessageNode[]) {
    return nodes.flatMap((node, index) => {
        const candidates = node.ledgerEntries?.filter(entry => entry.branchId === branchId && entry.upToMessageId === node.id && entry.swipeId === swipeId(node));
        if (!candidates?.length) return [];
        const revision = sceneRevision(nodes.slice(0, index + 1));
        return candidates.filter(entry => entry.revision === revision);
    });
}
export function projectLedger(arcs: SceneArc[], entries: LedgerEntry[], nodes: ChatMessageNode[]) {
    const facts = new Map<string, TemporalFact>();
    const chapters = new Map(arcs.map(arc => [arc.id, arc]));
    const byNode = new Map<string, LedgerEntry[]>();
    for (const entry of entries) { const list = byNode.get(entry.upToMessageId) ?? []; list.push(entry); byNode.set(entry.upToMessageId, list); }
    const changesAt = new Map<number, FactChange[]>();
    for (const arc of arcs) for (const change of arc.factChanges ?? []) {
        const floor = change.kind === 'add' ? change.fact.validFrom.floor : change.until.floor;
        const list = changesAt.get(floor) ?? []; list.push(change); changesAt.set(floor, list);
    }
    for (const node of nodes) {
        for (const change of changesAt.get(node.floor + 1) ?? []) applyFactChange(facts, change);
        for (const { action } of byNode.get(node.id) ?? []) {
            if (action.kind === 'retire') continue;
            if (action.kind !== 'correct') { applyFactChange(facts, action); continue; }
            const arc = chapters.get(action.id);
            if (arc) { const { storyTime, ...fields } = action.fields; chapters.set(arc.id, { ...arc, ...fields, time: { ...arc.time, storyTime } }); }
        }
    }
    return { facts: [...facts.values()], arcs: [...chapters.values()] };
}
export const ledgerTokenLimit = 1200;
export function ledgerMessages(facts: TemporalFact[], count: (text: string) => number) {
    const rank = (fact: TemporalFact) => fact.pinned ? 0 : fact.status === 'active' ? 1 : 2;
    const floor = (fact: TemporalFact) => (fact.validUntil ?? fact.validFrom).floor;
    const sorted = [...facts].sort((left, right) => rank(left) - rank(right) || floor(right) - floor(left) || left.id.localeCompare(right.id, 'en'));
    const messages: AssembledChatMessage[] = [];
    let tokens = 0, pinsOverflow = false;
    for (const fact of sorted) {
        const stamp = (value: Anchor) => `第${value.floor}楼·${value.storyTime}`;
        const until = fact.validUntil ? ` → ${stamp(fact.validUntil)}：${fact.validUntil.reason}` : '';
        const content = `[事实账 ${fact.status} | ${fact.category} | ${stamp(fact.validFrom)}${until}] ${fact.entities.join('、')}：${fact.statement}`;
        const cost = count(content) + 8;
        if (tokens + cost > ledgerTokenLimit) { if (fact.pinned) pinsOverflow = true; continue; }
        tokens += cost;
        messages.push({ role: 'system', content, sourceId: `ledger:${rank(fact) === 2 ? 'past' : 'keep'}:${fact.id}`, sourceLabel: '事实与伏笔', tokens: cost - 8 });
    }
    return { messages, tokens, pinsOverflow };
}
