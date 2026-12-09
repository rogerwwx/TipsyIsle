import type { CompletionRequestMessage } from '../core/platform-bridge';
import type { TokenizerSelection } from './token-counter';

export const defaultConnectionLimit = 200_000;
export function connectionLimit(value: unknown): number {
    const limit = Number(value);
    return Number.isSafeInteger(limit) && limit > 0 ? limit : defaultConnectionLimit;
}
export function effectiveContextLimit(settings: Record<string, unknown>) {
    return Math.min(connectionLimit(settings['api.context_window']), connectionLimit(settings['sampler.context_max_tokens'] ?? Number.MAX_SAFE_INTEGER));
}

export interface ContextBudget {
    limit: number;
    response: number;
    tokenizer?: TokenizerSelection;
    historyIds?: string[];
    latestUserId?: string;
}

export const contextMargin = (limit: number) => Math.ceil(limit * 0.05);
type Count = (text: string) => number;
const encoder = new TextEncoder();
export function guardCounter(model: string | undefined, selection: TokenizerSelection | undefined, count: Count): Count {
    return selection === 'estimate' || ((!selection || selection === 'auto') && !/^(?:gpt-(?:3\.5|4(?:o|\.\d+)?|5|6)|o[1-9])(?:-|\.|$)/i.test(model ?? ''))
        ? text => encoder.encode(text).byteLength : count;
}
export function messageCost(message: CompletionRequestMessage, count: Count) {
    const imageCost = 16384;
    const content = message.content;
    let cost = 8 + count(message.name ?? '');
    if (Array.isArray(content)) for (const part of content) cost += part.type === 'image_url' ? imageCost : count(JSON.stringify(part));
    else cost += count(content ?? '');
    if ('images' in message) cost += (message.images?.length ?? 0) * imageCost;
    for (const [key, value] of Object.entries(message)) {
        if (!['content','images','name','role','sourceId','sourceLabel','tokens','estimatedTokens','budgetProtected'].includes(key)) cost += count(JSON.stringify(value) ?? '');
    }
    return cost;
}

export function guardMessages<Message extends CompletionRequestMessage>(messages: Message[], budget: ContextBudget, count: Count, parameters: Record<string, unknown> = {}) {
    const responses = [parameters.max_tokens, parameters.max_completion_tokens, parameters.max_output_tokens,
        (parameters.generationConfig as Record<string, unknown> | undefined)?.maxOutputTokens].filter(value => value != null).map(Number);
    const reserve = responses.length ? Math.max(...responses) : budget.response;
    if (!Number.isSafeInteger(reserve) || reserve < 0 || !Number.isSafeInteger(budget.limit) || budget.limit <= 0) throw new Error('上下文容量或回复预留无效。');
    const extra = count(JSON.stringify(parameters)) + 4;
    const capacity = budget.limit - reserve - contextMargin(budget.limit) - extra;
    const costs = messages.map(message => messageCost(message, count));
    let used = costs.reduce((sum, cost) => sum + cost, 0);
    const history = new Set(budget.historyIds);
    const isRecall = (message: Message) => message.role === 'user' && 'sourceId' in message && message.sourceLabel === '缺页原文' && message.sourceId.startsWith('recall:') && !history.has(message.sourceId) && !message.budgetProtected;
    let lastUser = messages.length - 1;
    while (lastUser >= 0 && (messages[lastUser].role !== 'user' || isRecall(messages[lastUser]))) lastUser--;
    const drop = new Set<number>();
    for (let index = messages.length - 1; used > capacity && index >= 0; index--) {
        const message = messages[index];
        if (isRecall(message)) {
            drop.add(index); used -= costs[index];
        }
    }
    const droppedRecall = drop.size;
    for (let index = messages.length - 1; used > capacity && index >= 0; index--) {
        const message = messages[index];
        if (index !== lastUser && 'sourceId' in message && message.sourceId.startsWith('ledger:past:') && !message.budgetProtected) {
            drop.add(index); used -= costs[index];
        }
    }
    const droppedFacts = drop.size - droppedRecall;
    for (const [index, message] of messages.entries()) {
        if (used <= capacity) break;
        if (drop.has(index) || index === lastUser || !('sourceId' in message) || message.budgetProtected || message.sourceId === budget.latestUserId || !history.has(message.sourceId)) continue;
        drop.add(index); used -= costs[index];
    }
    if (used > capacity) throw new Error(`无法在 ${budget.limit} Token 的连接窗口内保留必要提示词、最新输入和 ${reserve} Token 回复预留。请缩短输入、减少世界书/插件内容或调低回复上限；未发送请求。`);
    return { messages: drop.size ? messages.filter((_, index) => !drop.has(index)) : messages, dropped: drop.size, droppedFacts, droppedRecall, used: used + extra };
}
