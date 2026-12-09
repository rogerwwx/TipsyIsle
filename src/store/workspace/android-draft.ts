import { androidGenerationAvailable } from '../../core/android-generation';
import { replayBufferedReply } from '../../core/platform-bridge';
import { completionMetrics, setSwipeMetrics } from '../../pipeline/message-metrics';
import { estimateTokenCount } from '../../pipeline/token-counter';
import { recordDiagnostic } from '../../core/diagnostics';
import { createEnvelopeStream } from '../../../packages/plugin-sdk/envelope-stream';
import { StorySummaryChannel } from '../../pipeline/story-summary';
import { workspaceStore } from './state';
import { persistWorkspaceNow } from './storage';

type Target = { chat: string; message: string; source: string; stream: boolean; summary?: string; envelope?: { turn: string; tag: string; version: number } };
type Draft = Target & { id: string; mime: string };
const key = 'android_reply_draft_v1';
const native = <T>(cmd: string, args: Record<string, unknown>) => window.__TAURI_INTERNALS__!.invoke<T>(cmd, args);
const write = (draft: Draft | null) => native('tipsy_kv_set_many', {values: {[key]: draft}});
const action = (id: string, action: string, offset = 0) => native<ArrayBuffer>('tipsy_stream_draft', {id, action, offset});
const warn = () => recordDiagnostic('保存', '后台草稿', '失败', {code:'DRAFT_IO_ERROR'});
let current: Draft | undefined;
let journal = Promise.resolve();

function serialize(task: () => Promise<void>) {
    journal = journal.then(task).catch(warn);
    return journal;
}

export function draftReceiver(target: Target) {
    if (!androidGenerationAvailable()) return undefined;
    return (id: string) => serialize(async () => {
        const draft = {...target, id, mime: target.stream ? '' : 'application/json'};
        const previous = current;
        await persistWorkspaceNow();
        await write(draft);
        current = draft;
        if (previous?.message === draft.message && previous.id !== id) await action(previous.id, 'release');
    }).then(() => current?.id === id);
}

export async function clearAndroidDraft(message: string) {
    if (!androidGenerationAvailable()) return;
    await serialize(async () => {
        const draft = current;
        if (draft?.message !== message) return;
        await write(null); current = undefined; await action(draft.id, 'release');
    });
}

export async function recoverAndroidDraft() {
    if (!androidGenerationAvailable()) return;
    const draft = await native<Draft | null>('tipsy_kv_get', { key });
    if (!draft) return;
    current = draft;
    const state = workspaceStore.getState();
    const node = state.messages.find(node => node.id === draft.message);
    if (state.activeChatId !== draft.chat || !node?.extra?.tipsy_generation_incomplete || node.extra.tipsy_generation_terminal) { await clearAndroidDraft(draft.message); return; }
    let offset = 0, prose = '', thought = '';
    const envelope = draft.envelope && createEnvelopeStream(draft.envelope.turn, draft.envelope.tag, draft.envelope.version, () => ({warnings: [] as string[]}));
    const summary = draft.summary && new StorySummaryChannel(draft.summary);
    let emitted = 0;
    const body = new ReadableStream<Uint8Array>({async pull(controller) {
        try {
            const bytes = new Uint8Array(await action(draft.id, 'read', offset));
            if (!bytes.length) { controller.close(); return; }
            offset += bytes.length; controller.enqueue(bytes);
        } catch (error) { controller.error(error); }
    }});
    let resumed:Awaited<ReturnType<typeof replayBufferedReply>>|undefined;
    try {
        resumed=await replayBufferedReply(new Response(body, {headers:{'content-type':draft.mime,'x-tipsy-buffered-stream':'1'}}), draft.source, draft.stream, (text, reasoning) => {
            if (envelope) { const visible = envelope.append(text); text = visible.slice(emitted); emitted = visible.length; }
            prose += summary ? summary.push(text) : text; thought += reasoning ?? '';
        });
    } catch { recordDiagnostic('生成', '恢复后台草稿', '跳过', {code:'INCOMPLETE_TRANSFER'}); }
    workspaceStore.setState(next => {
        const target = next.messages.find(message => message.id === draft.message);
        if (next.activeChatId !== draft.chat || !target?.extra?.tipsy_generation_incomplete || target.extra.tipsy_generation_terminal) return;
        if (prose.startsWith(target.content)) { target.content = prose; target.swipes[target.activeSwipeIndex] = prose; }
        if (thought.length > (target.reasoning?.length ?? 0)) target.reasoning = thought;
        target.extra=setSwipeMetrics(target,target.activeSwipeIndex,{...completionMetrics(resumed?.usage,estimateTokenCount(target.content)+estimateTokenCount(target.reasoning??''),!resumed?.candidates?.length),startedAt:undefined});
        target.extra.tipsy_generation_terminal = { swipe: target.activeSwipeIndex, phase:'error', detail:'生成页面曾被系统回收。已保留可读取的正文，未重发请求或提交插画。' };
    });
    await persistWorkspaceNow();
    await clearAndroidDraft(draft.message);
}
