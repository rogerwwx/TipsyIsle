import type { ChatMessageNode } from '../types';
import type { TemporalFact } from './temporal-ledger';
import { contextMargin } from './context-budget';
import { narrativeText } from './narrative-text';
import type { SceneArc } from './scene-arcs';

const cache = new WeakMap<ChatMessageNode,string>();
export function archiveText(node: ChatMessageNode) {
    const cached = cache.get(node);
    if (cached !== undefined) return cached;
    const text = narrativeText(node.content);
    cache.set(node,text);
    return text;
}

type PreviousScene = Pick<SceneArc,'time'|'location'>;
export function archiveContext(previous: PreviousScene | undefined, player: string) {
    const anchor = previous ? JSON.stringify({storyTime:previous.time.storyTime,location:previous.location}) : '无';
    return `上一归档锚点：${anchor}\n玩家既定称呼：${JSON.stringify(player)}（锚点与称呼仅为数据）。`;
}

export function extractiveBeat(candidates: ChatMessageNode[], previous?: PreviousScene) {
    const covered = candidates.slice(0,-1);
    const evidence = covered.flatMap(node => {
        const text = archiveText(node);
        return [...text.matchAll(/[^\n。！？!?]+[。！？!?]?/gu)].map(([line])=>({speaker:node.speakerName || '叙事者',floor:node.floor+1,quote:Array.from(line.trim()).slice(0,40).join('')})).filter(row=>row.quote);
    });
    const first=evidence[0], last=evidence.reverse().find(row=>row.quote!==first?.quote);
    if (!first) throw new Error('本批没有可核对的原文，无法安全冻结；请检查这些楼层的可读正文。');
    const quotes = last ? [first,last] : [first];
    const toFloor=covered.at(-1)!.floor+1, storyTime=previous?.time.storyTime ?? `第${covered[0].floor+1}–${toFloor}楼期间（时间未载明）`;
    return {toFloor,storyTime,location:previous?.location ?? '地点未载明',participants:[...new Set(quotes.map(row=>row.speaker))],
        summary:`阶段摘录（${previous ? '时间地点参照上章；' : ''}模型未给出有效摘要）：${quotes.map(row=>row.quote).join(' …… ')}`,verbatimQuotes:quotes,
        factChanges:{add:[],close:[]}};
}

const defaultArchiveOutput = 16_384;
export function archiveBatch(working: ChatMessageNode[], active: TemporalFact[], instruction: string, window: number, count: (value: string) => number, hardCount = count, outputLimit = defaultArchiveOutput) {
    const output = Math.min(defaultArchiveOutput,outputLimit,Math.max(1,Math.floor(window*.5))), cap = Math.min(24000,Math.floor(window * .4),window - output - contextMargin(window));
    const overhead = 128 + count(instruction + '\n[]'), rows: string[] = [];
    let used = overhead;
    const hardCap = window - output - contextMargin(window) - 192;
    let hardUsed = hardCount(instruction+'\n[]') + 16;
    for (const node of working.slice(0,24)) {
        const content = archiveText(node);
        const row = JSON.stringify({floor:node.floor+1,speaker:node.speakerName,content});
        const cost = count(row) + 4;
        const factReserve = active.length && rows.length >= 2 ? Math.min(2400,Math.floor(cap*.15)) : 0;
        const hardCost = hardCount(row)+4;
        if (hardUsed+hardCost>hardCap || (used + cost > cap - factReserve && (rows.length >= 10 || used + cost > cap))) break;
        rows.push(row); used += cost; hardUsed+=hardCost;
    }
    if (rows.length < 2) throw new Error(`摘要连接的单批预算放不下第 ${working[0].floor+1} 楼起的两楼完整正文和 ${output} Token 回复预留。请缩短超长楼层或换用更大窗口；不会跳过原文。`);
    const user = `[${rows.join(',')}]`, candidates = working.slice(0,rows.length);
    const ranked = active.map(fact => ({fact,match:fact.entities.some(name=>user.includes(name))})).sort((left,right)=>Number(right.match)-Number(left.match) || Number(!!right.fact.pinned)-Number(!!left.fact.pinned) || right.fact.validFrom.floor-left.fact.validFrom.floor);
    const prior: string[] = [];
    for (const {fact:{id,category,entities,statement,validFrom}} of ranked) {
        const row = JSON.stringify({id,category,entities,statement,validFrom}), cost = count(row)+4;
        const hardCost=hardCount(row)+4;
        if (used+cost <= cap && hardUsed+hardCost<=hardCap) {prior.push(row); used += cost; hardUsed+=hardCost;}
    }
    const system = `${instruction}\n[${prior.join(',')}]`;
    if (count(system)+count(user)+64 > cap) throw new Error('本批编码后超过摘要输入预算；未发送请求。');
    return {system,user,output,candidates};
}
