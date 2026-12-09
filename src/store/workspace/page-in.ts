import { guardCounter } from '../../pipeline/context-budget';
import { rankRecall, recallDocuments, recallMessages } from '../../pipeline/episodic-recall';
import type { AssemblePromptInput } from '../../pipeline/prompt-assembler';
import { prepareTokenCounter } from '../../pipeline/token-counter';
import { recallSimilarities } from '../../core/recall-vectors';
import { providerReferences } from '../../plugins/native/memory-recall';
import { getSchemaValues } from '../../registry/schema-registry';
import type { AssembledPromptResult } from '../../types';
import { scenePath } from './scene-memory';
import { swipeId } from '../chat-tree';

export async function pageIn(input: AssemblePromptInput, assembled: AssembledPromptResult, model: string, signal: AbortSignal) {
    const before = assembled.recallBeforeFloor ?? 0;
    if (before <= 1 || input.templatePreview || input.templateTask || input.helperGeneration) return [];
    const path = scenePath();
    if (!path.branchId || path.version !== input.recallVersion) return [];
    if (input.messages.some((node,index,nodes) => index > 1 && node.parentSwipeId && node.parentSwipeId !== swipeId(nodes[index-1]))) return [];
    const edited = input.interceptedHistory && new Map(input.interceptedHistory.map(row => [row.messageId,row]));
    const eligible = edited ? path.nodes.filter(node => edited.get(node.id)?.content === node.content) : path.nodes;
    const docs = recallDocuments(eligible,before,path.branchId,path.arcs,path.facts);
    if (!docs.length) return [];
    const recent = path.nodes.filter(node => node.floor+1 >= before);
    const query = (input.interceptedHistory ?? recent).filter(node => node.role === 'user').at(-1)?.content.slice(-600).trim() ?? '';
    const scene = recent.filter(node => node.role === 'assistant').at(-1)?.content.slice(-360).trim() ?? '';
    if (!query && !scene) return [];
    const ranked = rankRecall(docs,query,scene), lookup = [query,scene].filter(Boolean).join('\n');
    const [refs,scores,count] = await Promise.all([providerReferences(path.branchId,docs,lookup,before,signal),recallSimilarities(ranked,lookup,getSchemaValues(),signal),prepareTokenCounter(model,input.tokenizer)]);
    signal.throwIfAborted();
    if (path.version !== scenePath().version) return [];
    return recallMessages(ranked,refs,scores,guardCounter(model,input.tokenizer,count));
}
