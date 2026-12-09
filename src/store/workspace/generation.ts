import { rollbackStateChanges } from '../state-rollback';
import { diagnosticErrorKind, recordDiagnostic } from '../../core/diagnostics';
import { NO_PRESET } from '../../core/empty-workspace';
import { streamLlmCompletion, type CompletionRequestMessage, type CompletionResult, type CompletionToolCall } from '../../core/platform-bridge';
import { isLocalNetworkAddress, requireLocalNetwork } from '../../core/native-runtime';
import { hasActiveSPreset, readSPresetConfig, type SPresetOutputPreprocessing } from '../../compatibility/spreset-config';
import { createSPresetOutputProcessor, hasActiveSPresetOutput } from '../../core/spreset-output-stream';
import { StorySummaryChannel, summaryContentHash } from '../../pipeline/story-summary';
import { presetSamplingParameters } from '../../core/generation-settings';
import { resolveUseSystemPrompt } from '../../core/prompt-post-process';
import { runPromptPipelineAsync } from '../../pipeline/pipeline-worker-client';
import { applyRegexScripts, evaluateMacros, orderedRegexScripts } from '../../pipeline/macro-regex-engine';
import { analyzeMvuReply } from '../../compatibility/mvu-extra-analysis';
import { appendMvuRepair, buildMvuRepairTask, markMvuUpdateUnapplied } from '../../pipeline/mvu-repair';
import _ from 'lodash';
import { findUpdateMarkupBlocks, mvuUpdateStart } from '../../pipeline/mvu-markup';
import { getSchemaValues } from '../../registry/schema-registry';
import { DEFAULT_RESPONSE_TOKENS } from '../../core/generation-defaults';
import { effectiveContextLimit } from '../../pipeline/context-budget';
import { scheduleSceneArchive, scenePath, recordStoryBudget } from './scene-memory';
import { pageIn } from './page-in';
import { appendRecallTail } from '../../pipeline/episodic-recall';
import { estimateTokenCount, prepareTokenCounter, type TokenizerSelection } from '../../pipeline/token-counter';
import { completionMetrics, estimateTokenDelta, readSwipeMetrics, setSwipeMetrics, tokenDisplayBucket } from '../../pipeline/message-metrics';
import { scopedVariableStore, getScopedVariables } from '../scoped-variable-store';
import { activePath, swipeId } from '../chat-tree';
import type { BranchState } from '../branch-state';
import { messageRef, settled } from '../../plugins/native/story-port';
import { nativeGenerationContributions, notifyNativeReplySaved } from '../../plugins/native/host';
import { holdGeneration } from '../../core/android-generation';
import { clearAndroidDraft, draftReceiver } from './android-draft';
import { hasNsfwCheckpointListener, notifyCheckpoint } from '../../plugins/native/host';
import { closedParagraphs, startGeneration } from '../../plugins/native/checkpoints';
import { prepareNativePrompt, readNativeAfterScan } from '../../plugins/native/generation-stages';
import { streamStoryWithNativeTools } from '../../plugins/native/generation-tools';
import { continueNativeRoute } from '../../plugins/native/route-graph';
import { applyNativeContributions } from '../../plugins/native/prompt';
import { tavernEventBus } from '../../sandbox/event-bus';
import { commandCompatibilityRuntime, publishNativeGenerationProgress, requireCompatibilityRouteReady, saveCompatibilityBeforeRouteChange } from '../../compatibility/runtime-client';
import type { RuntimeResult, VariableWrite } from '../../compatibility/contracts';
import { readMvuCommands, settleMvuWithoutScripts, formatMvuMessageContent } from '../../pipeline/mvu-commands';
import { isMvuPatchFormatError } from '../../pipeline/mvu-patch';
import type { AssembledChatMessage, AssembledPromptResult, ChatMessageNode, LorebookEntry, LorebookInsertPosition } from '../../types';
import type { AssemblePromptInput } from '../../pipeline/prompt-assembler';
import { enqueuePersistentOperation, waitForReplicaCommit } from '../persistence';
import { globalRegexes } from '../global-regex-store';
import { workspaceStore } from './state';
import { getActivePreset, getActiveCharacter } from './library';
import { refreshMessageTemplates, schedulePreview, currentTemplateJobs, createPromptAssemblyInput, TemplateInputChangedError, ensureTemplatePreload } from './prompt';
import { persistWorkspace, persistWorkspaceNow, commitWorkspaceMutation } from './storage';
import { setStatusBanner } from './notice';
import { getActiveChatMessages, getEffectiveMvuSettings } from './queries';
import { getFreeChatConnection } from './sessions';
import { branchBusy } from './activity';
import { sealBranchPoint, readBranchState, restoreMessageSnapshot, captureMessageSnapshot, applyBranchState } from './branches';
import { saveHelperVariables, commitMvuMessage, validateHelperVariableWrite } from './story-variables';
import { getWorkspaceScripts } from './scripts';
import { appendChatMessage, messageNotification, clearMessageNotification } from './messages';
import { readNativeStory } from './runtime';
import { compatibilityRouteAddress, holdCompatibilityRoute } from '../../compatibility/route-address';
import { commitPromptTask } from './prompt-commit';
import { activePlugins } from '../../plugins/native/catalog';
import type { AttachmentSession,AttachmentCandidate } from '../../plugins/native/reply-attachment';
import { attachmentProviders } from '../../plugins/native/attachment-record';

type StoryStreamResult = CompletionResult & { estimatedOutputTokens?: number; inline?: { candidates: AttachmentCandidate[] } };

let activeAbortController: AbortController | null = null;

let generationNotificationMessage: string | undefined;
let extensionGenerationPreparation: AbortController | undefined;
let generationPreparationController: AbortController | undefined;

export function getGenerationNotificationMessage() { return generationNotificationMessage; }
export function canAppendDuringGenerationPreparation() { return !!extensionGenerationPreparation && !extensionGenerationPreparation.signal.aborted; }
export function isGenerationPreparing() { return !!generationPreparationController && !generationPreparationController.signal.aborted; }

export function stopActiveGeneration(): void {
    if (activeAbortController) {
        activeAbortController.abort();
        activeAbortController = null;
    }
}

export async function regenerateLastAssistantMessage(): Promise<string> {
    return sendUserMessageAndGenerate(undefined, 'regenerate', true);
}

/** Explicit reprocessing starts from the preceding state, so additive commands run once. */
export async function reprocessLastMvuMessage(extraModel = false): Promise<string> {
    const state = workspaceStore.getState();
    if (state.isGenerating || state.helperGenerationCount) throw new Error('请等待当前生成结束后重算变量');
    const path = getActiveChatMessages(state), target = path.at(-1);
    if (!target || target.role !== 'assistant' || !target.parentId) throw new Error('请先选择需要重算的助手回复');
    if (extraModel && getEffectiveMvuSettings(state).settings['mvu.mode'] !== '额外模型解析') throw new Error('请先在 MVU 参数或角色配置中启用额外模型解析');
    const source = path.slice(0, -1).reverse().map(message => getScopedVariables('message', { messageId: message.id })).find(value => value.stat_data);
    if (!source) throw new Error('前序消息尚无可用于重算的 MVU 变量');
    const original = getScopedVariables('message', { messageId: target.id });
    const basis = { ...structuredClone(original) };
    for (const key of ['stat_data', 'display_data', 'delta_data', 'schema']) {
        if (Object.hasOwn(source, key)) basis[key] = structuredClone(source[key]); else delete basis[key];
    }
    const controller = new AbortController(); activeAbortController = controller;
    workspaceStore.setState({ isGenerating: true });
    let saved = false;
    try {
        let content = target.content;
        if (extraModel) {
            const start = mvuUpdateStart(content);
            const last = findUpdateMarkupBlocks(content, 'update').filter(block => block.start >= start).at(-1);
            if (last) content = content.slice(0, last.start) + content.slice(last.end);
            saveHelperVariables(basis, { type: 'message', message_id: target.floor });
            workspaceStore.setState(draft => {
                const node = draft.messages.find(message => message.id === target.id)!;
                node.content = content;
                const swipe = node.swipes[node.activeSwipeIndex];
                node.swipes[node.activeSwipeIndex] = typeof swipe === 'string' ? content : { ...swipe, content };
            });
            content = await analyzeMvuReply(content, basis, controller.signal, true);
        }
        const before = extraModel ? getScopedVariables('message', { messageId: target.id }) : basis;
        const result = await commandCompatibilityRuntime('settle', [content, before], getWorkspaceScripts().some(script => script.enabled), false, controller.signal);
        const variables = result.variables ?? await settleMvuWithoutScripts(before, evaluateMacros(content, {
            userName: state.userName, charName: getActiveCharacter(state).name, variables: structuredClone(before) }),
            (command, error) => setStatusBanner(`MVU 命令 ${command.full_match}：${error instanceof Error ? error.message : String(error)}`));
        const hasMvuData = Object.hasOwn(before, 'stat_data') || Object.hasOwn(variables, 'stat_data');
        const messageContent = result.messageContent ?? formatMvuMessageContent(content, hasMvuData);
        controller.signal.throwIfAborted();
        const current = getActiveChatMessages().at(-1)!;
        await commitMvuMessage({ session: state.activeChatId, id: target.id, swipe: target.activeSwipeIndex, content: current.content },
            { variables, writes: result.writes });
        workspaceStore.setState(draft => {
            const node = draft.messages.find(message => message.id === target.id)!;
            node.content = messageContent;
            const swipe = node.swipes[node.activeSwipeIndex];
            node.swipes[node.activeSwipeIndex] = typeof swipe === 'string' ? node.content : { ...swipe, content: node.content };
            node.updatedAt = Date.now(); node.extra = { ...node.extra }; delete node.extra.tipsy_generation_incomplete;
        });
        saved = true; captureMessageSnapshot(target.id);
        await persistWorkspaceNow();
        await refreshMessageTemplates(true);
        return extraModel ? '已重新请求额外模型并结算当前回复变量。' : '已从前序变量重新结算当前回复。';
    } finally {
        if (!saved && extraModel) {
            saveHelperVariables(original, { type: 'message', message_id: target.floor });
            workspaceStore.setState(draft => {
                const node = draft.messages.find(message => message.id === target.id)!;
                node.content = target.content; node.swipes[node.activeSwipeIndex] = structuredClone(target.swipes[target.activeSwipeIndex]);
            });
        }
        workspaceStore.setState({ isGenerating: false, mvuExtraAnalysisActive: false });
        activeAbortController = null; persistWorkspace(); schedulePreview();
    }
}

export interface MvuRepairPreview {
    expected: { session: string; id: string; swipe: number; content: string; variables: Record<string, unknown> };
    result: { variables: Record<string, unknown>; writes?: VariableWrite[]; messageContent: string };
    before: unknown; after: unknown;
}

let lastMvuRepairUndo: { session: string; id: string; swipe: number; before: ChatMessageNode; after: ChatMessageNode;
    beforeVariables: ReturnType<typeof scopedVariableStore.getState>; afterVariables: ReturnType<typeof scopedVariableStore.getState> } | undefined;

/** Preview performs the model request and author validation once; applying never reruns them. */
export async function prepareMvuRepair(direction = ''): Promise<MvuRepairPreview | undefined> {
    const state = workspaceStore.getState(), path = getActiveChatMessages(state), target = path.at(-1);
    if (state.isGenerating || state.helperGenerationCount) throw new Error('请等待当前生成结束后校正变量');
    if (!target || target.role !== 'assistant' || !target.parentId) throw new Error('请先选择需要校正的助手回复');
    const before = structuredClone(getScopedVariables('message', { messageId: target.id }));
    if (!before.stat_data) throw new Error('当前回复尚无已结算的 MVU 变量');
    const previous = path.slice(0, -1).reverse().map(message => getScopedVariables('message', { messageId: message.id })).find(value => value.stat_data);
    const expected = { session: state.activeChatId, id: target.id, swipe: target.activeSwipeIndex, content: target.content, variables: before };
    const controller = new AbortController(); activeAbortController = controller;
    workspaceStore.setState({ isGenerating: true });
    try {
        const updateStart = mvuUpdateStart(target.content);
        const originalUnapplied = !!updateStart && !target.content.slice(updateStart).trim();
        const block = await analyzeMvuReply(target.content, before, controller.signal, true, { task: buildMvuRepairTask(previous?.stat_data, before.stat_data, originalUnapplied), direction });
        controller.signal.throwIfAborted();
        if (!readMvuCommands(block).commands.length) { setStatusBanner('当前变量无需增量校正。'); return; }
        const content = appendMvuRepair(target.content, block);
        const result = await commandCompatibilityRuntime('settle', [block, before, { strict: true, messageContent: content }], getWorkspaceScripts().some(script => script.enabled), false, controller.signal);
        const variables = result.variables ?? await settleMvuWithoutScripts(before, evaluateMacros(block, {
            userName: state.userName, charName: getActiveCharacter(state).name, variables: structuredClone(before) }), (_command, error) => { throw error; });
        controller.signal.throwIfAborted();
        if (_.isEqual(variables.stat_data, before.stat_data)) { setStatusBanner('校正未产生变量变化，已保留原回复。'); return; }
        const hasMvuData = Object.hasOwn(before, 'stat_data') || Object.hasOwn(variables, 'stat_data');
        return { expected, result: { variables, writes: result.writes, messageContent: result.messageContent ?? formatMvuMessageContent(content, hasMvuData) },
            before: before.stat_data, after: variables.stat_data };
    } finally {
        workspaceStore.setState({ isGenerating: false, mvuExtraAnalysisActive: false });
        activeAbortController = null; schedulePreview();
    }
}

export async function applyMvuRepair(preview: MvuRepairPreview): Promise<string> {
    if (workspaceStore.getState().isGenerating || workspaceStore.getState().helperGenerationCount) throw new Error('请等待当前生成结束后应用校正');
    const before = getActiveChatMessages().find(message => message.id === preview.expected.id);
    if (!before) throw new Error('校正所属消息已不存在');
    const beforeVariables = scopedVariableStore.getState();
    await commitMvuMessage(preview.expected, preview.result);
    captureMessageSnapshot(before.id);
    lastMvuRepairUndo = { session: preview.expected.session, id: before.id, swipe: preview.expected.swipe,
        before, after: getActiveChatMessages().find(message => message.id === before.id)!, beforeVariables, afterVariables: scopedVariableStore.getState() };
    await persistWorkspaceNow(); await refreshMessageTemplates(true);
    return '已应用增量校正，可撤销最近一次校正。';
}

export function canUndoMvuRepair(): boolean {
    const undo = lastMvuRepairUndo, state = workspaceStore.getState(), target = getActiveChatMessages(state).at(-1);
    return !!undo && undo.session === state.activeChatId && target?.id === undo.id && target.activeSwipeIndex === undo.swipe;
}

export async function undoMvuRepair(): Promise<string> {
    const undo = lastMvuRepairUndo;
    if (!undo || !canUndoMvuRepair()) throw new Error('当前消息没有可撤销的增量校正');
    if (workspaceStore.getState().isGenerating || workspaceStore.getState().helperGenerationCount) throw new Error('请等待生成结束后撤销校正');
    await enqueuePersistentOperation(() => commitWorkspaceMutation(() => {
        const target = getActiveChatMessages().at(-1)!;
        if (target.content !== undo.after.content || !_.isEqual(getScopedVariables('message', { messageId: undo.id }), undo.afterVariables.message[undo.id])) throw new Error('校正后正文或变量已修改，不能直接撤销');
        scopedVariableStore.setState(rollbackStateChanges(scopedVariableStore.getState(), undo.beforeVariables, undo.afterVariables));
        workspaceStore.setState(draft => { const index = draft.messages.findIndex(message => message.id === undo.id); draft.messages[index] = undo.before; });
    }));
    lastMvuRepairUndo = undefined; await refreshMessageTemplates(true); schedulePreview();
    return '已撤销最近一次增量校正。';
}

/** Script callers retain a single apply operation; the workspace offers a preview. */
export async function repairLastMvuMessage(direction = ''): Promise<string> {
    const preview = await prepareMvuRepair(direction);
    return preview ? applyMvuRepair(preview) : '当前变量无需增量校正。';
}

async function generateFreeReply(userText: string | undefined, regenerate: boolean, progress: (tokens: number) => void): Promise<string> {
    const state = workspaceStore.getState();
    const settings = getSchemaValues();
    const connection = getFreeChatConnection(state, settings);
    if (!connection.baseUrl || !connection.model) throw new Error('请先在连接设置中填写接口地址和模型名称。');
    const text = userText?.trim();
    if (branchBusy()) throw new Error('请等待当前操作完成。');
    const previous = getActiveChatMessages(state).at(-1);
    const replaceReply = regenerate && previous?.role === 'assistant' && !!previous.parentId;
    if (!text && !replaceReply && !(regenerate && previous?.role === 'user')) return '';

    const generationStartedAt = Date.now();
    const controller = new AbortController();
    activeAbortController = controller;
    workspaceStore.setState({ isGenerating: true, streamingReasoning: '' });
    if (text) appendChatMessage('user', text);
    const leaf = replaceReply ? previous.parentId : workspaceStore.getState().activeLeafId;
    const path = activePath(workspaceStore.getState().messages, leaf);
    const parent = path.at(-1);
    const id = `msg_${crypto.randomUUID()}`;
    let content = '', reasoning = '';
    let placeholder = false;
    let streamedOutputTokens = 0;
    try {
        const count = await prepareTokenCounter(connection.model, (settings['sampler.tokenizer'] ?? 'auto') as TokenizerSelection);
        controller.signal.throwIfAborted();
        const parameters = presetSamplingParameters(NO_PRESET, settings);
        let remaining = effectiveContextLimit(settings) - Number(parameters.max_tokens ?? DEFAULT_RESPONSE_TOKENS) - 3;
        const messages: import('../../types').AssembledPromptMessage[] = [];
        for (let index = path.length - 1; index >= 0; index--) {
            const { id: sourceId, role, content } = path[index];
            if ((role !== 'assistant' && role !== 'user') || !content) continue;
            const tokens = count(content) + 4;
            if (tokens > remaining) {
                if (!messages.length) throw new Error('这条消息超过了可用的上下文容量，请缩短消息或调整模型设置。');
                break;
            }
            messages.unshift({ sourceId, sourceLabel: '对话历史', role, content, tokens });
            remaining -= tokens;
        }
        while (messages[0]?.role === 'assistant') messages.shift();
        if (!messages.length) throw new Error('当前分支没有可发送的用户消息。');

        const promptTokens = messages.reduce((sum, item) => sum + item.tokens, 0);
        const node: ChatMessageNode = { id, messageId: id, parentId: leaf, parentSwipeId: parent ? swipeId(parent) : undefined,
            floor: path.length, role: 'assistant', speakerName: 'AI', content: '', swipes: [''], activeSwipeIndex: 0,
            branchOrigin: replaceReply ? previous.branchOrigin ?? previous.id : undefined,
            createdAt: Date.now(), updatedAt: Date.now(),
            extra: { tipsy_generation_incomplete: true, tipsy_metrics: { 0: { startedAt: generationStartedAt, outputTokens: 0 } } } };
        workspaceStore.setState(draft => {
            if (promptTokens > 0 && parent?.role === 'user') {
                const userNode = draft.messages.find(item => item.id === parent.id);
                if (userNode) userNode.extra = setSwipeMetrics(userNode, userNode.activeSwipeIndex, { promptTokens });
            }
            draft.messages.push(node); draft.activeLeafId = id;
        });
        placeholder = true;
        let lastBucket = -1, lastMetricsAt = 0;
        const result = await streamLlmCompletion({ ...connection, messages, parameters, stream: settings['api.stream'] !== false,
            contextBudget: { limit: effectiveContextLimit(settings), response: DEFAULT_RESPONSE_TOKENS, historyIds: messages.map(message => message.sourceId) },
            prepareAndroidDraft: draftReceiver({chat:state.activeChatId, message:id, source:connection.source, stream:settings['api.stream'] !== false}),
            signal: controller.signal, requireReplyText: true, onToken: (text, thought = '') => {
                if (controller.signal.aborted) return;
                content += text; reasoning += thought;
                streamedOutputTokens += estimateTokenDelta(text) + estimateTokenDelta(thought);
                progress(streamedOutputTokens);
                const nextBucket = tokenDisplayBucket(streamedOutputTokens);
                const now = Date.now();
                const shouldSyncMetrics = nextBucket !== lastBucket && (lastBucket <= 0 || now - lastMetricsAt >= 400);
                if (shouldSyncMetrics) { lastBucket = nextBucket; lastMetricsAt = now; }
                workspaceStore.setState(draft => {
                    const reply = draft.messages.at(-1)!;
                    reply.content = content; reply.swipes[0] = content;
                    if (shouldSyncMetrics) {
                        reply.extra = setSwipeMetrics(reply, reply.activeSwipeIndex, { outputTokens: nextBucket, startedAt: generationStartedAt });
                    }
                    draft.streamingReasoning = reasoning;
                });
            } });
        controller.signal.throwIfAborted();
        content = result.content; reasoning = result.reasoning;
        const durationMs = Math.max(100, Date.now() - generationStartedAt);
        const estimatedFallback = Math.max(Math.ceil(streamedOutputTokens), estimateTokenCount(content) + (reasoning ? estimateTokenCount(reasoning) : 0));
        const candidates = (result.candidates ?? [result]).map(({ content, reasoning }) => ({ content, reasoning }));
        workspaceStore.setState(draft => {
            if (result.usage?.promptTokens && result.usage.promptTokens > 0 && parent?.role === 'user') {
                const userNode = draft.messages.find(item => item.id === parent.id);
                if (userNode) userNode.extra = setSwipeMetrics(userNode, userNode.activeSwipeIndex, { promptTokens: result.usage.promptTokens });
            }
            const reply = draft.messages.at(-1)!;
            reply.extra = undefined;
            for (const [candidateIndex, candidate] of candidates.entries()) {
                const outputTokens = candidateIndex === 0 ? estimatedFallback
                    : estimateTokenCount(candidate.content) + (candidate.reasoning ? estimateTokenCount(candidate.reasoning) : 0);
                reply.extra = setSwipeMetrics(reply, candidateIndex, { durationMs, ...completionMetrics(result.usage,outputTokens,candidates.length===1), startedAt: undefined });
            }
            Object.assign(reply, { content, reasoning, swipes: candidates, updatedAt: Date.now() });
        });
        return content;
    } catch (error) {
        const stopped = controller.signal.aborted;
        if (!content.trim()) content = '';
        if (!stopped && !placeholder) recordDiagnostic('生成', '夜灯畅谈', '失败', { stage: '准备对话', code: diagnosticErrorKind(error) });
        if (placeholder) workspaceStore.setState(draft => {
            if (content) {
                const reply = draft.messages.at(-1)!;
                const durationMs = Math.max(100, Date.now() - generationStartedAt);
                const outputTokens = Math.max(Math.ceil(streamedOutputTokens), estimateTokenCount(content) + (reasoning ? estimateTokenCount(reasoning) : 0));
                reply.extra = setSwipeMetrics({ ...reply, extra: { tipsy_generation_incomplete: true, tipsy_generation_terminal: { swipe: 0, phase: stopped ? 'stopped' : 'error', detail: stopped ? '' : String(error) } } }, 0, { durationMs, outputTokens });
                Object.assign(reply, { content, reasoning, swipes: [{ content, reasoning }], updatedAt: Date.now() });
            } else {
                draft.messages.pop();
                draft.activeLeafId = replaceReply ? previous.id : leaf;
            }
        });
        setStatusBanner(stopped ? (content ? '已停止生成，已保留收到的回复。' : '已停止生成。')
            : `生成失败：${error instanceof Error ? error.message : String(error)}`, { kind: stopped ? 'info' : 'error' });
        return content;
    } finally {
        activeAbortController = null;
        workspaceStore.setState({ isGenerating: false, streamingReasoning: '' });
        await persistWorkspaceNow();
        await clearAndroidDraft(id);
    }
}

export async function sendUserMessageAndGenerate(userText?: string, generationType: 'normal' | 'regenerate' = 'normal', requestLocalAccess = false): Promise<string> {
    let phaseStarted = performance.now();
    const finishPhase = (stage: string) => {
        const now = performance.now(), elapsedMs = Math.round(now - phaseStarted);
        phaseStarted = now;
        if (elapsedMs >= 250) recordDiagnostic('生成', '故事预处理', '成功', { stage, elapsedMs });
    };
    await waitForReplicaCommit();
    const startingState = workspaceStore.getState();
    if (startingState.isGenerating) return '';
    if (requestLocalAccess) {
        const settings = getSchemaValues();
        const baseUrl = startingState.sessionKind === 'free' ? getFreeChatConnection(startingState, settings).baseUrl : String(settings['api.custom_url'] ?? '').trim();
        if (isLocalNetworkAddress(baseUrl)) await requireLocalNetwork(true);
        const current = workspaceStore.getState();
        if (current.activeChatId !== startingState.activeChatId || current.isGenerating) return '';
    }
    if (startingState.sessionKind === 'free') {
        const release = holdGeneration('story');
        try { return await generateFreeReply(userText, generationType === 'regenerate', release.progress); } finally { await release(); }
    }
    if (!getActiveCharacter().id) throw new Error('请先从馆藏选择一个故事。');
    if (workspaceStore.getState().isGenerating) return '';
    requireCompatibilityRouteReady();
    if (generationType === 'regenerate') await saveCompatibilityBeforeRouteChange();
    if (workspaceStore.getState().isGenerating) return '';
    const generationStartedAt = Date.now();
    finishPhase('等待存档、连接与路线就绪');
    const release = holdGeneration('story');
    try { return await generateStoryTurn(userText, generationType, generationStartedAt, finishPhase, release.progress); } finally { await release(); }
}

async function generateStoryTurn(userText: string | undefined, generationType: 'regenerate' | 'normal', generationStartedAt: number, finishPhase: (stage: string) => void, progress: (tokens: number) => void): Promise<string> {
    const controller = new AbortController();
    activeAbortController = controller;
    workspaceStore.setState(draft => { draft.isGenerating = true; });
    let assembled: AssembledPromptResult;
    let assemblyInput: AssemblePromptInput;
    let nativeContributions: Awaited<ReturnType<typeof nativeGenerationContributions>> = [];
    let originalLeaf: string | undefined;
    let originalMetadata: ReturnType<typeof workspaceStore.getState>['chatMetadata'];
    let originalRoute: string | undefined;
    let releaseRoute: (() => void) | undefined;
    let regeneratedNodes: ChatMessageNode[] | undefined;
    let regeneratedDeletedIds: string[] | undefined;
    let regeneratedPlaceholderId: string | undefined;
    try {
        const { rendering } = currentTemplateJobs();
        if (rendering) {
            try { await rendering; }
            catch (error) { if (!(error instanceof TemplateInputChangedError)) throw error; }
        }
        await ensureTemplatePreload();
        finishPhase('等待已有渲染与模板预载');
        controller.signal.throwIfAborted();
        if (generationType === 'regenerate') {
            const latest = getActiveChatMessages().at(-1);
            if (!latest || latest.role !== 'assistant' || !latest.parentId) throw new Error('当前没有可以重新生成的角色回复');
            originalLeaf = latest.id;
            const address = compatibilityRouteAddress();
            originalRoute = readNativeStory().route?.routeId;
            releaseRoute = holdCompatibilityRoute(address);
            captureMessageSnapshot(latest.id);
            const current = workspaceStore.getState();
            originalMetadata = current.chatMetadata;
            const removed = new Set<string>([latest.id]);
            for (let changed = true; changed;) {
                changed = false;
                for (const node of current.messages) if (node.parentId && removed.has(node.parentId) && !removed.has(node.id)) { removed.add(node.id); changed = true; }
            }
            regeneratedNodes = structuredClone(current.messages.filter(node => removed.has(node.id)));
            regeneratedDeletedIds = [...current.deletedMessageIds ?? []];
            workspaceStore.setState(draft => {
                draft.messages = draft.messages.filter(node => !removed.has(node.id));
                draft.deletedMessageIds = [...new Set([...(draft.deletedMessageIds ?? []), ...removed])];
                draft.activeLeafId = latest.parentId;
            });
            restoreMessageSnapshot(latest.parentId);
            workspaceStore.setState({ chatMetadata: originalMetadata });
        }
        const sent = userText?.trim() ? appendChatMessage('user', userText.trim(), controller.signal) : undefined;
        if (sent) finishPhase('新增楼层、继承变量与快照');
        const pendingMessage = sent ?? getActiveChatMessages().at(-1);
        generationPreparationController = controller;
        if (pendingMessage) {
            generationNotificationMessage = pendingMessage.id;
            await messageNotification(pendingMessage.id);
            clearMessageNotification(pendingMessage.id);
        }
        if (sent) {
            finishPhase('等待消息事件与分支封存');
            await refreshMessageTemplates(true);
            await commandCompatibilityRuntime('event', ['user_message_rendered', sent.floor]);
        }
        finishPhase(sent ? '渲染模板与楼层事件' : '恢复路线与消息事件');
        generationNotificationMessage = undefined;
        controller.signal.throwIfAborted();
        const activePresetForGen = getActivePreset();
        const required = getWorkspaceScripts().some(s => s.enabled) || hasActiveSPreset(activePresetForGen);
        await tavernEventBus.emit('generation_started', { type: generationType, characterId: workspaceStore.getState().activeCharacterId });
        extensionGenerationPreparation = controller;
        const prepared = await commandCompatibilityRuntime('beforeGeneration', [generationType], required)
            .finally(() => { if (extensionGenerationPreparation === controller) extensionGenerationPreparation = undefined; });
        finishPhase('生成前脚本与扩展');
        if (prepared.generationAborted) {
            if (originalLeaf) {
                const noticeAdded = workspaceStore.getState().activeLeafId !== regeneratedNodes?.find(node => node.id === originalLeaf)?.parentId;
                workspaceStore.setState(draft => {
                    if (regeneratedNodes?.length) draft.messages.push(...regeneratedNodes);
                    draft.deletedMessageIds = regeneratedDeletedIds;
                    if (!noticeAdded) draft.activeLeafId = originalLeaf!;
                });
                if (!noticeAdded) restoreMessageSnapshot(originalLeaf);
            }
            await commandCompatibilityRuntime('event', ['generation_stopped']).catch(error => console.warn('生成停止事件执行失败', error));
            await tavernEventBus.emit('generation_stopped', { intercepted: true });
            releaseRoute?.();
            if (originalLeaf) await commandCompatibilityRuntime('refreshRouteMemory').catch(error => console.warn('恢复路线记忆失败', error));
            workspaceStore.setState({ isGenerating: false });
            activeAbortController = null;
            persistWorkspace();
            return '';
        }
        ({ assembled, assemblyInput, nativeContributions } = await prepareStoryPrompt(prepared, generationType, controller, finishPhase));
        if (generationPreparationController === controller) generationPreparationController = undefined;
    } catch (error) {
        if (generationPreparationController === controller) generationPreparationController = undefined;
        if (!controller.signal.aborted) recordDiagnostic('生成', '故事续写', '失败', { stage: '准备提示词与故事状态', code: diagnosticErrorKind(error) });
        generationNotificationMessage = undefined;
        if (originalLeaf) {
            workspaceStore.setState(draft => {
                if (regeneratedNodes?.length) draft.messages.push(...structuredClone(regeneratedNodes));
                draft.deletedMessageIds = regeneratedDeletedIds;
                draft.activeLeafId = originalLeaf!;
            });
            restoreMessageSnapshot(originalLeaf);
        }
        const message = error instanceof Error ? error.message : String(error);
        setStatusBanner(controller.signal.aborted ? '已停止生成。' : `生成准备失败：${message}`, { kind: controller.signal.aborted ? 'info' : 'error' });
        try { await commandCompatibilityRuntime('event', ['generation_stopped']); }
        catch (eventError) { console.warn('生成停止事件执行失败', eventError); }
        try { await commandCompatibilityRuntime('event', ['generation_ended', getActiveChatMessages().length - 1]); }
        catch (eventError) { console.warn('生成结束事件执行失败', eventError); }
        await tavernEventBus.emit('generation_stopped', { error: message });
        await tavernEventBus.emit('generation_ended', { stopped: true });
        releaseRoute?.();
        if (originalLeaf) await commandCompatibilityRuntime('refreshRouteMemory').catch(error => console.warn('恢复路线记忆失败', error));
        workspaceStore.setState(draft => { draft.isGenerating = false; });
        activeAbortController = null;
        persistWorkspace();
        throw error;
    }
    const state = workspaceStore.getState();
    const card = getActiveCharacter(state);
    const schemaVals = getSchemaValues();

    const apiSource = String(schemaVals['api.chat_completion_source'] ?? 'openai');
    const baseUrl = String(schemaVals['api.custom_url'] ?? '').trim();
    const apiKey = String(schemaVals['api.key'] ?? '').trim();
    const model = String(schemaVals['api.model'] ?? 'gpt-4o-mini').trim();

    const path = getActiveChatMessages(state);
    const floor = path.length;
    const placeholderId = `msg_${crypto.randomUUID()}`;
    const checkpointCycle=startGeneration(placeholderId,controller.signal);
    regeneratedPlaceholderId = placeholderId;
    const prevNode = path.at(-1);
    const promptTarget = prevNode?.role === 'user' ? { id: prevNode.id, swipe: prevNode.activeSwipeIndex } : undefined;
    const promptTokens = assembled.tokenUsage.total;

    const assistantNode: ChatMessageNode = {
        id: placeholderId,
        branchOrigin: originalLeaf ? state.messages.find(node => node.id === originalLeaf)?.branchOrigin ?? originalLeaf : undefined,
        messageId: placeholderId,
        parentId: prevNode ? (prevNode.id || null) : null,
        parentSwipeId: prevNode ? swipeId(prevNode) : undefined,
        floor,
        role: 'assistant',
        speakerName: card.name,
        content: '',
        swipes: [''],
        activeSwipeIndex: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        tokenCount: 0,
        extra: { tipsy_generation_incomplete: true, tipsy_metrics: { 0: { startedAt: generationStartedAt, outputTokens: 0 } } },
    };
    continueNativeRoute(state.messages, path, assistantNode, originalRoute);
    let completed = false;
    let firstCandidateSettled = false;
    let replyBase: BranchState | undefined;
    let failed = false;
    let resultContent = '';
    let stage = '准备回复节点';
    const summaryChannel = new StorySummaryChannel();
    try {
        if (prevNode) captureMessageSnapshot(prevNode.id);
        const assistantVariables = { ...getScopedVariables('chat', { chatId: state.activeChatId }), ...(prevNode ? getScopedVariables('message', { messageId: prevNode.id }) : {}) };
        workspaceStore.setState(draft => {
            if (promptTokens > 0 && promptTarget) {
                const userNode = draft.messages.find(node => node.id === promptTarget.id);
                if (userNode) userNode.extra = setSwipeMetrics(userNode, promptTarget.swipe, { promptTokens });
            }
            draft.streamingReasoning = '';
            draft.nativeToolPreview = undefined;
            draft.messages.push(assistantNode);
            draft.activeLeafId = assistantNode.id;
            draft.timedStates = structuredClone(assembled.nextTimedStates);
        });
        saveHelperVariables(assistantVariables, { type: 'message', message_id: floor });
        captureMessageSnapshot(placeholderId);
        replyBase = readBranchState(workspaceStore.getState(), workspaceStore.getState().messages.find(node => node.id === placeholderId)!);

        stage = '生成回复';
        finishPhase('建立回复与分支快照');
        const streamed = await streamStoryReply(controller, state, assembled, assemblyInput, nativeContributions, placeholderId, floor, summaryChannel,
            { apiSource, baseUrl, apiKey, model, schemaVals }, generationStartedAt, progress);
        controller.signal.throwIfAborted();

        stage = '应用回复与分支状态';
        const firstContent = await settleStoryCandidates(streamed, summaryChannel, controller, state, card, assembled, placeholderId, floor, () => { firstCandidateSettled = true; }, generationStartedAt, promptTarget);
        workspaceStore.setState(draft => {
            const target = draft.messages.find(message => message.id === placeholderId)!;
            target.extra = { ...target.extra }; delete target.extra.tipsy_generation_incomplete;
        });
        completed = true;
        resultContent = firstContent;
        generationNotificationMessage = placeholderId;
        stage = '触发回复事件与渲染';
        await commandCompatibilityRuntime('settledMessageReceived', [floor]);
        const received = workspaceStore.getState().messages.find(message => message.id === placeholderId);
        if (received?.luminaDirections || received?.nativeAttachments) {
            const { luminaDirections, nativeAttachments, ...publicMessage } = received;
            await tavernEventBus.emit('message_received', publicMessage);
        } else await tavernEventBus.emit('message_received', received);
        await refreshMessageTemplates(true);
        await commandCompatibilityRuntime('event', ['character_message_rendered', floor]);
        resultContent = workspaceStore.getState().messages.find(message => message.id === placeholderId)?.content ?? firstContent;
    } catch (err) {
        if (!controller.signal.aborted) recordDiagnostic('生成', '故事续写', '失败', { stage, code: diagnosticErrorKind(err) });
        failed = true;
        const msg = err instanceof Error ? err.message : String(err);
        workspaceStore.setState((draft) => {
            draft.nativeToolPreview = undefined;
            const target = draft.messages.find((m) => m.id === placeholderId);
            if (target && !target.reasoning) target.reasoning = draft.streamingReasoning;
            if (target && !completed) {
                const currentMetrics = readSwipeMetrics(target, target.activeSwipeIndex);
                const partialTokens = currentMetrics?.outputTokens ?? (target.content || target.reasoning
                    ? estimateTokenCount(target.content) + (target.reasoning ? estimateTokenCount(target.reasoning) : 0) : 0);
                target.extra = setSwipeMetrics({
                    ...target,
                    extra: {
                        ...target.extra,
                        tipsy_generation_terminal: { swipe: target.activeSwipeIndex,
                            phase: controller.signal.aborted ? 'stopped' : 'error', detail: controller.signal.aborted ? '' : msg },
                    },
                }, target.activeSwipeIndex, {
                    durationMs: Math.max(100, Date.now() - generationStartedAt),
                    outputTokens: partialTokens,
                    startedAt: undefined,
                });
                target.updatedAt = Date.now();
            }
        });
        setStatusBanner(controller.signal.aborted ? '已停止生成，已保留收到的回复。' : completed ? `回复已保存，作者事件执行失败：${msg}` : `生成或变量结算失败：${msg}`, { kind: controller.signal.aborted ? 'info' : 'error' });
    } finally {
        if (regeneratedNodes?.length && !completed && regeneratedPlaceholderId) {
            const removedGenerated = new Set<string>();
            const currentMessages = workspaceStore.getState().messages;
            for (const node of currentMessages) if (node.id === regeneratedPlaceholderId && !node.content.trim()) removedGenerated.add(node.id);
            for (let changed = true; changed;) {
                changed = false;
                for (const node of currentMessages) if (node.parentId && removedGenerated.has(node.parentId) && !removedGenerated.has(node.id)) { removedGenerated.add(node.id); changed = true; }
            }
            workspaceStore.setState(draft => {
                draft.messages = draft.messages.filter(node => !removedGenerated.has(node.id));
                draft.messages.push(...structuredClone(regeneratedNodes));
                draft.deletedMessageIds = regeneratedDeletedIds;
                draft.activeLeafId = originalLeaf!;
            });
            restoreMessageSnapshot(originalLeaf!);
        }
        releaseRoute?.();
        if (originalLeaf && !completed) await commandCompatibilityRuntime('refreshRouteMemory').catch(error => console.warn('恢复路线记忆失败', error));
        generationNotificationMessage = placeholderId;
        if (failed || controller.signal.aborted) {
            try { await commandCompatibilityRuntime('event', ['generation_stopped', floor]); }
            catch (eventError) { console.warn('生成停止事件执行失败', eventError); }
            await tavernEventBus.emit('generation_stopped', { messageId: placeholderId });
        }
        try { await commandCompatibilityRuntime('event', ['generation_ended', floor]); }
        catch (eventError) { setStatusBanner(`生成结束事件执行失败：${String(eventError)}`); }
        if (completed) resultContent = workspaceStore.getState().messages.find(message => message.id === placeholderId)?.content ?? resultContent;
        await tavernEventBus.emit('generation_ended', { messageId: placeholderId, content: resultContent, stopped: failed || controller.signal.aborted });
        if (!completed && !firstCandidateSettled && !(regeneratedNodes?.length && regeneratedPlaceholderId)) {
            if (replyBase) applyBranchState(replyBase);
            workspaceStore.setState(draft => { draft.timedStates = structuredClone(state.timedStates); });
        }
        captureMessageSnapshot(placeholderId);
        if (completed) sealBranchPoint(true);
        generationNotificationMessage = undefined;
        if (generationPreparationController === controller) generationPreparationController = undefined;
        const readyStory = readNativeStory(), readyReply = readyStory.path.at(-1);
        const reply = completed && readyReply?.id === placeholderId && settled(readyReply) ? messageRef(readyReply) : undefined;
        workspaceStore.setState(draft => {
            draft.isGenerating = false; draft.mvuExtraAnalysisActive = false;
            if (reply && readyStory.ref) draft.nativeStoryReply = { id: crypto.randomUUID(), at: Date.now(), origin: 'local',
                kind: 'story.replySaved', chatId: readyStory.ref.chatId, route: readyStory.route ?? undefined, reply, generation: generationType };
        });
        activeAbortController = null;
        if (completed) {
            const view = readNativeStory();
            if (reply) {
                await persistWorkspaceNow().then(async () => { scheduleSceneArchive(state.activeChatId, placeholderId); await clearAndroidDraft(placeholderId); await notifyNativeReplySaved(view, reply, generationType); })
                    .catch(error => {checkpointCycle.fail();setStatusBanner(`保存失败：${error instanceof Error ? error.message : String(error)}`);});
            } else {checkpointCycle.fail();await persistWorkspaceNow();await clearAndroidDraft(placeholderId);}
        } else {checkpointCycle.fail();await persistWorkspaceNow();await clearAndroidDraft(placeholderId);}
    }
    schedulePreview();
    return resultContent;
}

async function prepareStoryPrompt(prepared: { injections?: AssemblePromptInput['injections']; interceptedHistory?: AssemblePromptInput['interceptedHistory'] },
    generationType: 'normal' | 'regenerate', controller: AbortController, finishPhase: (stage: string) => void) {
    let assembled: AssembledPromptResult;
    let nativeContributions: Awaited<ReturnType<typeof nativeGenerationContributions>>;
    const originalState = workspaceStore.getState();
    const assemblyInput = createPromptAssemblyInput(prepared.injections);
    finishPhase('复制本轮提示词输入');
    assemblyInput.interceptedHistory = prepared.interceptedHistory;
    assemblyInput.generationType = generationType;
    const legacyContributions = nativeGenerationContributions(generationType, controller.signal).catch(() => []);
    const stages = await prepareNativePrompt(assemblyInput, generationType, controller.signal);
    finishPhase('准备原生插件');
    if (stages) assemblyInput.nativePrompt = stages.plan;
    try {
        [assembled, nativeContributions] = await Promise.all([runPromptPipelineAsync(assemblyInput, controller.signal, false, readNativeAfterScan), legacyContributions]);
    } finally { stages?.close(); }
    if ((assembled.recallBeforeFloor ?? 0) > 1) assemblyInput.recallVersion = scenePath(originalState).version;
    finishPhase('世界书、历史、分词与插件组装');
    await commitPromptTask(assembled, assemblyInput, controller.signal);
    finishPhase('校验并保存提示词状态');
    workspaceStore.setState(draft => { draft.lastAssembledPrompt = assembled; });
    if (assembled.compatibilityWarnings?.length) setStatusBanner(assembled.compatibilityWarnings[0], { kind: 'warning' });
    controller.signal.throwIfAborted();
    return { assembled, assemblyInput, nativeContributions };
}

const WI_POSITION_TO_NUMBER: Record<LorebookInsertPosition, number> = {
    before_char: 0,
    after_char: 1,
    an_top: 2,
    before_an: 2,
    an_bottom: 3,
    after_an: 3,
    at_depth: 4,
    before_example: 5,
    after_example: 6,
    outlet: 7,
};

const WI_ROLE_TO_NUMBER: Record<'system' | 'user' | 'assistant', number> = {
    system: 0,
    user: 1,
    assistant: 2,
};

function formatWorldInfoEntriesForCompat(entries: LorebookEntry[]): Array<Record<string, unknown>> {
    return (entries ?? []).map(entry => ({
        uid: entry.uid,
        world: entry.world ?? '',
        comment: entry.comment ?? '',
        content: entry.content ?? '',
        constant: Boolean(entry.constant),
        position: WI_POSITION_TO_NUMBER[entry.position] ?? 0,
        depth: Number(entry.depth ?? 4),
        order: Number(entry.order ?? 100),
        role: WI_ROLE_TO_NUMBER[entry.role ?? 'system'] ?? 0,
    }));
}

function buildSPresetDraftMessages(messages: AssembledChatMessage[]): Array<Record<string, unknown>> {
    return messages.map(message => ({
        role: message.role,
        content: message.images?.length
            ? [{ type: 'text', text: message.content }, ...message.images.map(url => ({ type: 'image_url', image_url: { url } }))]
            : message.content,
        ...(message.name ? { name: message.name } : {}),
    }));
}

async function streamStoryReply(controller: AbortController, state: ReturnType<typeof workspaceStore.getState>, assembled: AssembledPromptResult,
    assemblyInput: AssemblePromptInput, nativeContributions: Awaited<ReturnType<typeof nativeGenerationContributions>>,
    placeholderId: string, floor: number, summaryChannel: StorySummaryChannel,
    connection: { apiSource: string; baseUrl: string; apiKey: string; model: string; schemaVals: ReturnType<typeof getSchemaValues> },
    generationStartedAt: number, progress: (tokens: number) => void): Promise<StoryStreamResult> {
    const { apiSource, baseUrl, apiKey, model, schemaVals } = connection;
    let previewSummary = new StorySummaryChannel(summaryChannel.tag);
    const checkpoints = [{ nsfwMode: false, count: 0, midFired: false }];
    if (hasNsfwCheckpointListener()) checkpoints.push({ nsfwMode: true, count: 0, midFired: false });
    let streamedOutputTokens = 0;
    let lastBucket = -1;
    let lastMetricsAt = 0;
    if (!baseUrl) {
        const simulatedChunks = [
            '尚未配置模型连接，本条为本地演示提示。\n\n',
            '请在「参数与连接」中填写 OpenAI Chat Completions 兼容接口地址、API Key 和模型名称，再开始对话。',
        ];

        let built = '';
        for (const chunk of simulatedChunks) {
            await new Promise((r) => setTimeout(r, 90));
            controller.signal.throwIfAborted();
            built += chunk;
            streamedOutputTokens += estimateTokenDelta(chunk);
            progress(streamedOutputTokens);
            const nextBucket = tokenDisplayBucket(streamedOutputTokens);
            workspaceStore.setState((draft) => {
                const target = draft.messages.find((m) => m.id === placeholderId);
                if (target) {
                    target.content = built;
                    target.swipes[target.activeSwipeIndex] = built;
                    target.extra = setSwipeMetrics(target, target.activeSwipeIndex, { outputTokens: nextBucket, startedAt: generationStartedAt });
                }
            });
            await tavernEventBus.emit('generation_stream_token', chunk);
        }

        return { content: built, reasoning: '', estimatedOutputTokens: Math.ceil(streamedOutputTokens) };
    }
    const activePreset = getActivePreset(state);
    const preparedMessages = await applyNativeContributions(assembled, assemblyInput, nativeContributions, summaryChannel.messages(assembled.messages), controller.signal);
    let finalMessages: CompletionRequestMessage[] = preparedMessages;
    const finalParameters: Record<string, unknown> = structuredClone(
        assembled.generationSettings?.parameters ?? presetSamplingParameters(activePreset, schemaVals),
    );
    const resolvedModel = assembled.generationSettings?.model ?? model;
    const resolvedStream = assembled.generationSettings?.stream ?? schemaVals['api.stream'] !== false;
    let spresetOutputConfig: SPresetOutputPreprocessing | undefined;

    if (hasActiveSPreset(activePreset)) {
        const spresetDraft: Record<string, unknown> = {
            model: resolvedModel,
            messages: buildSPresetDraftMessages(preparedMessages),
            ...finalParameters,
            stream: resolvedStream,
            chat_completion_source: apiSource,
        };
        const spresetResult = await commandCompatibilityRuntime(
            'runSPresetFinalRequest',
            [{ request: spresetDraft, activatedLorebookEntries: formatWorldInfoEntriesForCompat(assembled.activatedLorebookEntries) }],
            true,
        );
        if (spresetResult.spresetApplied && spresetResult.spresetRequest) {
            const rewritten = spresetResult.spresetRequest;
            if (Array.isArray(rewritten.messages)) {
                const original = new Map<string, AssembledChatMessage | null>();
                buildSPresetDraftMessages(preparedMessages).forEach((message, index) => {
                    const key = JSON.stringify(message);
                    original.set(key, original.has(key) ? null : preparedMessages[index]);
                });
                finalMessages = rewritten.messages.map(message => original.get(JSON.stringify(message)) ?? message) as CompletionRequestMessage[];
            }
            for (const key of ['tools', 'tool_choice', 'toolConfig', 'response_format', 'json_schema']) {
                if (rewritten[key] !== undefined) finalParameters[key] = rewritten[key];
                else if (key in spresetDraft) delete finalParameters[key];
            }
            for (const key of [
                'stop', 'stop_sequences',
                'temperature', 'max_tokens', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty', 'repetition_penalty', 'min_p', 'seed', 'n',
            ]) {
                if (rewritten[key] !== undefined) finalParameters[key] = rewritten[key];
            }
            if (spresetResult.spresetDeletedReasoningEffort) {
                delete finalParameters.reasoning_effort;
            }
        }
        spresetOutputConfig = spresetResult.spresetOutputPreprocessing ?? readSPresetConfig(activePreset)?.outputPreprocessing;
    }

    const spresetProcessor = hasActiveSPresetOutput(spresetOutputConfig)
        ? createSPresetOutputProcessor(spresetOutputConfig)
        : undefined;
    let lastLiveText = '';

    let inline: AttachmentSession | undefined;
    const providers=attachmentProviders(activePlugins());
    if (providers.length) {
        try {
            const { negotiateAttachment } = await import('../../plugins/native/reply-attachment');
            const extensions = (raw: unknown) => (raw as { extensions?: unknown } | undefined)?.extensions;
            inline = await negotiateAttachment(providers,readNativeStory(), assembled.tokenUsage.budgetRemaining - (assemblyInput.maxResponseTokens ?? DEFAULT_RESPONSE_TOKENS),
                [getActiveCharacter(state).extensions,extensions(activePreset.rawData),...assembled.activatedLorebookEntries.map(entry=>extensions(entry.rawData))],
                !!spresetProcessor || !!finalParameters.tools || !!finalParameters.response_format || activePlugins().some(plugin=>plugin.grants.includes('generation.tools') && plugin.manifest.tools?.length),controller.signal);
            if (inline) finalMessages = [{role:'system',content:inline.prefix}, ...finalMessages, {role:'user',content:inline.dynamic}];
        } catch (error) { setStatusBanner(`本轮不自动显影：${error instanceof Error ? error.message : '协商失败'}`, {kind:'warning'}); }
        controller.signal.throwIfAborted();
    }

    finalMessages = appendRecallTail(finalMessages, await pageIn(assemblyInput, assembled, resolvedModel, controller.signal));

    const emitStreamingProgress = (nextContent: string | null, deltaContent: string, deltaReasoning: string, addedTokens = 0) => {
        streamedOutputTokens += addedTokens || (estimateTokenDelta(deltaContent) + estimateTokenDelta(deltaReasoning));
        progress(streamedOutputTokens);
        const nextBucket = tokenDisplayBucket(streamedOutputTokens);
        const now = Date.now();
        const shouldSyncMetrics = nextBucket !== lastBucket && (lastBucket <= 0 || now - lastMetricsAt >= 400);
        if (shouldSyncMetrics) { lastBucket = nextBucket; lastMetricsAt = now; }
        workspaceStore.setState((draft) => {
            draft.nativeToolPreview = undefined;
            if (deltaReasoning) {
                draft.streamingReasoning += deltaReasoning;
            }
            const target = draft.messages.find((m) => m.id === placeholderId);
            if (target) {
                if (nextContent !== null) {
                    target.content = nextContent;
                    target.swipes[target.activeSwipeIndex] = target.content;
                } else if (deltaContent) {
                    target.content += deltaContent;
                    target.swipes[target.activeSwipeIndex] = target.content;
                }
                if (shouldSyncMetrics) {
                    target.extra = setSwipeMetrics(target, target.activeSwipeIndex, { outputTokens: nextBucket, startedAt: generationStartedAt });
                }
            }
        });
        if (deltaContent) void tavernEventBus.emit('generation_stream_token', deltaContent);
        const current = workspaceStore.getState();
        const node = current.messages.find(message => message.id === placeholderId);
        if (node && /\n/.test(deltaContent)) for (const checkpoint of checkpoints) {
            const mid = checkpoint.count >= 4;
            if (mid && (checkpoint.midFired || node.content.length < 2200)) continue;
            const parts = closedParagraphs(node.content, mid ? 24 : 4, checkpoint.nsfwMode);
            const settledText = parts.join('\n\n');
            if (mid ? parts.length < 8 || settledText.length < 1850 : parts.length <= checkpoint.count) continue;
            if (mid) checkpoint.midFired = true;
            else checkpoint.count = parts.length;
            const view = readNativeStory();
            const candidateId = swipeId(node);
            const routeId = node.nativeRouteAnchors?.[candidateId];
            const route = routeId ? { chatId: current.activeChatId, routeId } : view.route;
            if (route) notifyCheckpoint({ ...view, route }, {
                id: `${placeholderId}:${mid ? 'mid:' : ''}${parts.length}`, generationId: placeholderId, route,
                draft: { messageId: placeholderId, swipeId: candidateId, floor }, settledText: settledText.slice(0, 12000), paragraphCount: parts.length,
                kind: assemblyInput.generationType === 'regenerate' ? 'regenerate' : 'normal',
            }, controller.signal, checkpoint.nsfwMode);
        }
        publishNativeGenerationProgress(placeholderId, floor, node?.content ?? '', current.streamingReasoning);
    };

    let recordUsage:ReturnType<typeof recordStoryBudget> | undefined;
    const result = await streamStoryWithNativeTools({
        onRequestBudget:(used,limit)=>{recordUsage=recordStoryBudget(state,used,limit);},
        contextBudget: { limit: Math.min(assemblyInput.maxContextTokens!, effectiveContextLimit(schemaVals)), response: assemblyInput.maxResponseTokens!, tokenizer: assemblyInput.tokenizer,
            historyIds: assemblyInput.messages.map(message => message.id), latestUserId: assemblyInput.messages.filter(message => message.role === 'user').at(-1)?.id },
        prepareAndroidDraft: !spresetProcessor && assemblyInput.generationType !== 'regenerate' ? draftReceiver({chat:state.activeChatId, message:placeholderId, source:apiSource, stream:resolvedStream, summary:summaryChannel.tag, envelope:inline?.envelope}) : undefined,
        source: apiSource,
        baseUrl,
        apiKey,
        model: resolvedModel,
        messages: finalMessages,
        parameters: finalParameters,
        useSystemPrompt: resolveUseSystemPrompt(activePreset, schemaVals),
        promptNames: { userName: assemblyInput.userName, charName: assemblyInput.character.name },
        stream: resolvedStream,
        signal: controller.signal,
        ...(spresetProcessor && spresetOutputConfig?.consumeToolCalls ? { requireReplyText: false } : {}),
        ...(spresetProcessor ? {
            onToolCallsDelta: (calls: CompletionToolCall[]) => {
                if (controller.signal.aborted) return;
                const nextText = spresetProcessor.onToolCallsDelta(calls);
                if (nextText === null) return;
                const deltaText = nextText.startsWith(lastLiveText) ? nextText.slice(lastLiveText.length) : nextText;
                lastLiveText = nextText;
                emitStreamingProgress(nextText, deltaText, '');
            },
        } : {}),
        onToken: (rawDeltaContent, deltaReasoning = '') => {
            if (controller.signal.aborted) return;
            if (spresetProcessor) {
                const nextText = spresetProcessor.onTextDelta(rawDeltaContent);
                const deltaText = nextText.startsWith(lastLiveText)
                    ? nextText.slice(lastLiveText.length)
                    : nextText !== lastLiveText ? nextText : '';
                if (!deltaText && !deltaReasoning && nextText === lastLiveText) return;
                lastLiveText = nextText;
                emitStreamingProgress(nextText, deltaText, deltaReasoning, estimateTokenDelta(rawDeltaContent) + estimateTokenDelta(deltaReasoning));
                return;
            }
            const deltaContent = summaryChannel.push(inline ? inline.delta(rawDeltaContent) : rawDeltaContent);
            emitStreamingProgress(null, deltaContent, deltaReasoning, estimateTokenDelta(rawDeltaContent) + estimateTokenDelta(deltaReasoning));
        },
    }, delta => {
        if (!delta) {
            previewSummary = new StorySummaryChannel(summaryChannel.tag);
            workspaceStore.setState({ nativeToolPreview: undefined });
            return;
        }
        if (controller.signal.aborted) return;
        const content = previewSummary.push(delta.content);
        if (!content && !delta.reasoning) return;
        workspaceStore.setState(draft => {
            const preview = draft.nativeToolPreview ??= { id: placeholderId, content: '', reasoning: '' };
            preview.content += content;
            preview.reasoning += delta.reasoning;
        });
    });

    recordUsage?.(result.usage);
    if (spresetProcessor) {
        const rawCandidates = result.candidates ?? [result];
        const finalizedCandidates = rawCandidates.map((candidate, index) => {
            const processor = index === 0 ? spresetProcessor : createSPresetOutputProcessor(spresetOutputConfig);
            const finalized = processor.finalize(candidate.content, candidate.tool_calls);
            return {
                ...candidate,
                content: finalized.content,
                ...(finalized.toolCalls?.length ? { tool_calls: finalized.toolCalls } : { tool_calls: undefined }),
            };
        });
        if (!finalizedCandidates.some(candidate => candidate.content.trim() || candidate.tool_calls?.length)) {
            throw new Error('模型接口没有返回可显示的正文，请重试。');
        }
        const primary = finalizedCandidates[0]!;
        if (primary.content !== lastLiveText) {
            workspaceStore.setState(draft => {
                const target = draft.messages.find(message => message.id === placeholderId);
                if (target) {
                    target.content = primary.content;
                    target.swipes[target.activeSwipeIndex] = primary.content;
                }
            });
        }
        return {
            ...result,
            content: primary.content,
            ...(primary.tool_calls?.length ? { tool_calls: primary.tool_calls } : { tool_calls: undefined }),
            ...(finalizedCandidates.length > 1 ? { candidates: finalizedCandidates } : {}),
            estimatedOutputTokens: Math.ceil(streamedOutputTokens),
        };
    }

    if (inline) {
        const raw = result.candidates ?? [result], candidates = raw.map(candidate=>inline!.split(candidate.content,candidate.finishReason));
        return { ...result, content:candidates[0].prose, candidates:raw.map((candidate,index)=>({...candidate,content:candidates[index].prose})), inline:{candidates}, estimatedOutputTokens:Math.ceil(streamedOutputTokens) };
    }
    return { ...result, estimatedOutputTokens: Math.ceil(streamedOutputTokens) };
}

async function settleStoryCandidates(result: StoryStreamResult, summaryChannel: StorySummaryChannel, controller: AbortController,
    state: ReturnType<typeof workspaceStore.getState>, card: ReturnType<typeof getActiveCharacter>, assembled: AssembledPromptResult,
    placeholderId: string, floor: number, firstSettled: () => void,
    generationStartedAt = Date.now(), promptTarget?: { id: string; swipe: number }): Promise<string> {
    const durationMs = Math.max(100, Date.now() - generationStartedAt);
    const estimatedFromStream = result.estimatedOutputTokens ?? 0;
    const summaries = (result.candidates ?? [result]).map(candidate => summaryChannel.split(candidate.content));
    const streamed = { ...result, content: summaries[0].content, candidates: (result.candidates ?? [result]).map((candidate, index) => ({ ...candidate, content: summaries[index].content })) };
    publishNativeGenerationProgress(placeholderId, floor, streamed.content, streamed.reasoning, true);
    if (streamed.reasoning) await commandCompatibilityRuntime('event', ['stream_reasoning_done', streamed.reasoning, null, floor, 'done']);
    const candidates = streamed.candidates;
    const candidateBase = readBranchState(workspaceStore.getState(), workspaceStore.getState().messages.find(node => node.id === placeholderId)!);
    const candidateVariables = structuredClone(getScopedVariables('message', { messageId: placeholderId }));
    const candidateTemplateState = { injections: workspaceStore.getState().templateInjections, activations: workspaceStore.getState().templateActivations };
    workspaceStore.setState(draft => {
        const target = draft.messages.find(message => message.id === placeholderId)!;
        target.swipes = candidates.map(candidate => ({ content: candidate.content, reasoning: candidate.reasoning,
            extra: { reasoning_signature: candidate.reasoning_signature, tool_calls: candidate.tool_calls } }));
    });
    let firstContent = streamed.content;
    let skippedMvu = false;
    try {
        for (const [index, candidate] of candidates.entries()) {
            controller.signal.throwIfAborted();
            if (index > 0) applyBranchState(candidateBase);
            workspaceStore.setState(draft => {
                const target = draft.messages.find(message => message.id === placeholderId)!;
                target.activeSwipeIndex = index; target.content = candidate.content; target.reasoning = candidate.reasoning;
                draft.timedStates = structuredClone(assembled.nextTimedStates);
                draft.templateInjections = structuredClone(candidateTemplateState.injections);
                draft.templateActivations = structuredClone(candidateTemplateState.activations);
            });
            if (index > 0) saveHelperVariables(structuredClone(candidateVariables), { type: 'message', message_id: floor });
            // Each candidate starts at the same pre-reply state; additive MVU commands cannot leak between swipes.
            let before = getScopedVariables('message', { messageId: placeholderId });
            let analyzed = candidate.content;
            let settled: RuntimeResult;
            let skippedCandidateMvu = false;
            try {
                analyzed = await analyzeMvuReply(candidate.content, before, controller.signal, false, undefined, placeholderId);
                before = getScopedVariables('message', { messageId: placeholderId });
                settled = await commandCompatibilityRuntime('settle', [analyzed, before, { reportFormatError: true }], getWorkspaceScripts().some(script => script.enabled), false, controller.signal);
                if (!settled.variables) settled.variables = await settleMvuWithoutScripts(before,
                    evaluateMacros(analyzed, { userName: state.userName, charName: card.name, variables: structuredClone(before) }),
                    (command, error) => setStatusBanner(`MVU 命令 ${command.full_match}：${error instanceof Error ? error.message : String(error)}`), true);
            } catch (error) {
                controller.signal.throwIfAborted();
                if (!isMvuPatchFormatError(error)) throw error;
                settled = { variables: before };
                skippedCandidateMvu = skippedMvu = true;
            }
            controller.signal.throwIfAborted();
            const variables = settled.variables!;
            const hasMvuData = Object.hasOwn(before, 'stat_data') || Object.hasOwn(variables, 'stat_data');
            const settledText = settled.messageContent ?? formatMvuMessageContent(analyzed, hasMvuData);
            const activePreset = getActivePreset(state);
            const regexMacroContext = {
                userName: state.userName,
                charName: card.name,
                variables,
                globalVariables: getScopedVariables('global'),
                variableScopes: {
                    global: getScopedVariables('global'),
                    chat: getScopedVariables('chat', { chatId: state.activeChatId }),
                    message: variables,
                    character: getScopedVariables('character', { characterId: card.id }),
                    preset: getScopedVariables('preset', { presetId: activePreset.id }),
                },
            };
            const regexes = orderedRegexScripts(globalRegexes(), activePreset.regexScripts, card.regexScripts);
            const output = applyRegexScripts(settledText, regexes, {
                stage: 'ai_output', role: 'assistant', macroContext: regexMacroContext });
            const reasoning = applyRegexScripts(candidate.reasoning, regexes, {
                stage: 'reasoning', role: 'assistant', macroContext: regexMacroContext });
            const content = skippedCandidateMvu ? markMvuUpdateUnapplied(output) : output;
            let savedDirection;
            try { if (result.inline) savedDirection = await result.inline.candidates[index].save(content,floor); }
            catch { setStatusBanner('分镜无法保存，本楼正文不受影响', {kind:'warning'}); }
            controller.signal.throwIfAborted();
            const writes = skippedCandidateMvu ? [] : [...(settled.writes ?? []), { variables, option: { type: 'message', message_id: floor } }];
            for (const write of writes) validateHelperVariableWrite(write.variables, write.option);
            for (const write of writes) saveHelperVariables(write.variables, write.option);
            workspaceStore.setState(draft => {
                if (index === 0 && result.usage?.promptTokens && result.usage.promptTokens > 0 && promptTarget) {
                    const userNode = draft.messages.find(message => message.id === promptTarget.id);
                    if (userNode) userNode.extra = setSwipeMetrics(userNode, promptTarget.swipe, { promptTokens: result.usage.promptTokens });
                }
                const target = draft.messages.find(message => message.id === placeholderId)!;
                target.content = content; target.reasoning = reasoning;
                target.swipes[index] = { content, reasoning, extra: { reasoning_signature: candidate.reasoning_signature, tool_calls: candidate.tool_calls } };
                if(savedDirection) ((target.nativeAttachments ??= {})[swipeId(target,index)] ??= {})[savedDirection.id]=savedDirection.record;
                const fallbackTokens = estimateTokenCount(candidate.content) + (candidate.reasoning ? estimateTokenCount(candidate.reasoning) : 0);
                const estimate = index === 0 ? Math.max(estimatedFromStream, fallbackTokens) : fallbackTokens;
                target.extra = setSwipeMetrics(target, index, { durationMs, ...completionMetrics(result.usage,estimate,candidates.length===1), startedAt: undefined });
                const summary = summaries[index];
                if (summary.summary && summary.source) (target.storySummaries ??= {})[swipeId(target, index)] = {
                    text: summary.summary, source: summary.source, contentHash: summaryContentHash(content),
                };
                target.updatedAt = Date.now();
            });
            captureMessageSnapshot(placeholderId);
            sealBranchPoint(true);
            if (index === 0) { firstContent = content; firstSettled(); }
        }
    } finally {
        workspaceStore.setState(draft => {
            const target = draft.messages.find(message => message.id === placeholderId)!;
            target.activeSwipeIndex = 0;
            const first = target.swipes[0];
            target.content = typeof first === 'string' ? first : first.content;
            target.reasoning = typeof first === 'string' ? '' : first.reasoning ?? '';
        });
        restoreMessageSnapshot(placeholderId);
    }
    if (skippedMvu) setStatusBanner('回复已保留，但有回复版本的变量更新无法应用，已保留原变量。可在输入框附近使用「增量校正变量」。', { kind: 'warning' });
    return firstContent;
}
