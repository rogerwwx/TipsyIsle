import { platformFetch } from './native-runtime';
import { providerUsage, withStreamUsage } from './provider-usage.mjs';
import { guardCounter, guardMessages, type ContextBudget } from '../pipeline/context-budget';
import { diagnosticErrorKind, diagnosticOperation, diagnosticTransport } from './diagnostics';
import { geminiReplyAdapter, requestGeminiCompletion } from './gemini-completion';
import { claudeReplyAdapter, requestClaudeCompletion } from './claude-completion';
import { openAiResponsesReplyAdapter, requestOpenAiResponsesCompletion } from './openai-responses-completion';
import { isGeminiSource } from './gemini-endpoint';
import { encodeSnapshots, decodeSnapshot, usesImmutableStorySnapshot } from './snapshot-codec';
import { copySyncState, SYNC_KEY, type SyncState } from './sync/protocol';
/**
 * TipsyIsle Unified Cross-Platform Bridge (`PlatformBridge`)
 * Automatically adapts to:
 * 1. Tauri v2 Native Runtime (Desktop .exe & Mobile .apk via `__TAURI_INTERNALS__`)
 * 2. TipsyIsle Local SQLite/HTTP Gateway (`/api/tipsy/*`)
 * 3. Pure Offline IndexedDB / LocalStorage Fallback
 */

import { excludeRequestFields } from './request-fields';
import type {
    AssembledPromptMessage,
    ChatMessageNode,
    NormalizedCharacterCard,
    NormalizedLorebook,
    NormalizedPreset,
    ThemePresetPackage,
} from '../types';

declare global {
    interface Window {
        __TAURI_INTERNALS__?: {
            invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
        };
        __TIPSY_ISLE__?: Record<string, unknown>;
    }
}

export type RuntimeFlavor = 'tauri-native' | 'local-gateway' | 'browser-offline';

let detectedFlavor: RuntimeFlavor | null = null;

export async function detectRuntimeFlavor(): Promise<RuntimeFlavor> {
    if (detectedFlavor) return detectedFlavor;
    if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__?.invoke) {
        detectedFlavor = 'tauri-native';
        return detectedFlavor;
    }
    try {
        const res = await fetch('/api/tipsy-isle/health', { method: 'GET' });
        if (res.ok) {
            detectedFlavor = 'local-gateway';
            return detectedFlavor;
        }
    } catch {
        // Offline browser mode
    }
    detectedFlavor = 'browser-offline';
    return detectedFlavor;
}

export interface StreamCompletionRequest {
    contextBudget?: ContextBudget;
    source: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    messages: CompletionRequestMessage[];
    parameters: Record<string, unknown>;
    includeBody?: Record<string, unknown>;
    excludeBody?: string[];
    includeHeaders?: Record<string, string>;
    useSystemPrompt?: boolean;
    promptNames?: { userName: string; charName: string };
    stream?: boolean;
    provider?: { provider: string; api?: string; authType?: 'api_key' | 'oauth'; thinkingLevel?: string; contextWindow?: number };
    signal?: AbortSignal;
    onToken: (deltaContent: string, deltaReasoning?: string) => void;
    onToolCall?: () => void;
    onToolCallsDelta?: (toolCalls: CompletionToolCall[]) => void;
    requireReplyText?: boolean;
    archiveResponse?: boolean;
    onResponseData?: () => void;
    onRequestBudget?: (used: number, limit: number) => void;
    prepareAndroidDraft?: import('./android-generation').PrepareDraft;
}
export type CompletionRequestPart =
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string; [key: string]: unknown } }
    | { type: string; [key: string]: unknown };
export type CompletionRequestMessage = AssembledPromptMessage | {
    role: 'assistant' | 'user' | 'system';
    content?: string | CompletionRequestPart[] | null;
    name?: string;
    tool_calls?: CompletionToolCall[];
    reasoning_content?: string;
    reasoning_signature?: string;
    thoughtSignature?: string;
} | { role: 'tool'; content: string; tool_call_id: string; name?: string; isError?: boolean };

/**
 * Universal SSE Streaming LLM Client.
 * Uses the local gateway, Tauri HTTP, or direct browser HTTP depending on the runtime.
 */
export interface CompletionToolCall {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
    thought_signature?: string;
    signature?: string;
    extra_content?: { google?: { thoughtSignature?: string }; [key: string]: unknown };
}
export interface CompletionUsage { promptTokens?: number; outputTokens?: number; cachedTokens?:number; cacheWriteTokens?:number }
export interface CompletionCandidate { content: string; reasoning: string; finishReason?: string; reasoning_signature?: string; tool_calls?: CompletionToolCall[] }
export interface CompletionResult extends CompletionCandidate { candidates?: CompletionCandidate[]; usage?: CompletionUsage }
function defaultStreamUsage(req:StreamCompletionRequest) {
    const body={...req.parameters,...req.includeBody};
    return (req.includeBody?.stream ?? req.stream ?? true) === true && !req.provider && !['claude','anthropic','gemini','makersuite','vertexai','openai-responses'].includes(req.source) && !('stream_options' in body) && !req.excludeBody?.some(key => key === 'stream_options' || key.startsWith('stream_options.'));
}
function replyText(value: unknown): string {
    if (typeof value === 'string') return value;
    if (!Array.isArray(value)) return '';
    return value.map(part => part?.type === 'text' || part?.type === 'output_text'
        ? typeof part.text === 'string' ? part.text : '' : '').join('');
}

class EmptyReplyError extends Error {
    constructor(finishReason?: string) {
        super(finishReason === 'length' || finishReason === 'MAX_TOKENS'
            ? '模型在输出正文前已达到回复长度上限，请调高最大回复长度后重试。'
            : finishReason === 'content_filter' ? '模型服务过滤了这次回复，请调整消息后重试。'
            : '模型接口没有返回可显示的正文，请重试。');
    }
}

function withCandidates(candidates: CompletionCandidate[], req: Pick<StreamCompletionRequest,'requireReplyText'>, finishReason?: string, usage?: CompletionUsage): CompletionResult {
    const available = req.requireReplyText ? candidates.filter(candidate => candidate.content.trim()) : candidates;
    if (!available.length) throw new EmptyReplyError(finishReason);
    const hasUsage = usage && Object.keys(usage).length > 0;
    return { ...available[0], ...(hasUsage ? { usage } : {}), ...(available.length > 1 ? { candidates: available } : {}) };
}

const candidateFrom = (message: any): CompletionCandidate => ({ content: replyText(message.content) || replyText(message.refusal),
    reasoning: typeof message.reasoning_content === 'string' ? message.reasoning_content : typeof message.reasoning === 'string' ? message.reasoning : '',
    ...(message.reasoning_signature ? { reasoning_signature: message.reasoning_signature } : {}), ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) });
export async function streamLlmCompletion(req: StreamCompletionRequest): Promise<CompletionResult> {
    const report = diagnosticOperation('生成', '请求模型');
    let stage = '选择请求方式', httpStatus: number | undefined, detail: string | undefined;
    try {
        if (req.contextBudget) {
            const { prepareTokenCounter } = await import('../pipeline/token-counter');
            const count = await prepareTokenCounter(req.model, req.contextBudget.tokenizer);
            const parameters = { ...req.parameters, ...req.includeBody };
            if (['messages','contents','input','model'].some(key => key in parameters)) throw new Error('自定义请求体不能覆盖已校验的模型或消息。');
            const finalCount = guardCounter(req.model, req.contextBudget.tokenizer, count);
            const first = guardMessages(req.messages, req.contextBudget, finalCount, defaultStreamUsage(req) ? {...req.parameters, stream_options:{include_usage:true}} : req.parameters);
            const guarded = req.includeBody ? guardMessages(first.messages, req.contextBudget, finalCount, defaultStreamUsage(req) ? {...parameters, stream_options:{include_usage:true}} : parameters) : first;
            req.onRequestBudget?.(guarded.used,req.contextBudget.limit);
            req = { ...req, messages: guarded.messages };
        }
        const flavor = await detectRuntimeFlavor();
        detail = diagnosticTransport(flavor, req.baseUrl);
        const nativeGemini = flavor === 'tauri-native' && !req.provider && isGeminiSource(req.source);
        const nativeClaude=flavor==='tauri-native'&&!req.provider&&['claude','anthropic'].includes(req.source);
        const nativeResponses = flavor === 'tauri-native' && !req.provider && req.source === 'openai-responses';
        if (flavor !== 'local-gateway' && !nativeGemini && !nativeClaude && !nativeResponses && (req.provider || isGeminiSource(req.source) || ['claude', 'anthropic', 'vertexai', 'openai-responses'].includes(req.source))) {
            throw new Error(flavor === 'tauri-native'
                ? '当前客户端不支持 Google Cloud 本机环境凭证或本机网关账号授权，请改用 API Key 直连协议（OpenAI 兼容、OpenAI Responses、Claude 或 Gemini）。'
                : '当前网页未连接模型网关。请用 npm start 打开本地网页版，或改用浏览器可直连的 OpenAI 兼容接口。');
        }
        stage = '发送请求';
        const response = nativeClaude
            ? await requestClaudeCompletion(req)
            : nativeGemini
              ? await requestGeminiCompletion(req)
              : nativeResponses
                ? await requestOpenAiResponsesCompletion(req)
                : await requestChatCompletion(req, flavor === 'local-gateway');
        httpStatus = response.status;
        req.onResponseData?.();
        stage = !response.ok ? 'HTTP 响应' : req.stream === false ? '读取回复' : '读取回复流';
        const adapter = nativeClaude
            ? claudeReplyAdapter()
            : nativeGemini
              ? geminiReplyAdapter()
              : nativeResponses
                ? openAiResponsesReplyAdapter()
                : undefined;
        const result = await readCompletionResponse(response, req, adapter);
        report('成功', { stage, httpStatus, detail });
        return result;
    } catch (error) {
        const timedOut = req.signal?.reason?.name === 'TimeoutError';
        report(req.signal?.aborted && !timedOut ? '取消' : '失败', { stage, httpStatus, detail,
            code: timedOut ? 'TimeoutError' : httpStatus && httpStatus >= 400 ? 'HTTP_ERROR' : error instanceof EmptyReplyError ? 'EMPTY_REPLY' : req.signal?.aborted ? 'AbortError' : error instanceof InterruptedResponse ? 'STREAM_INTERRUPTED' : diagnosticErrorKind(error) });
        throw error;
    }
}

async function requestChatCompletion(req: StreamCompletionRequest, gateway: boolean): Promise<Response> {
    const baseUrl = req.baseUrl.replace(/\/+$/, '');
    const targetUrl =
        gateway
            ? '/api/tipsy-isle/llm/stream'
            : baseUrl.endsWith('/chat/completions')
              ? baseUrl
              : `${baseUrl}/chat/completions`;

    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
    };
    if (req.apiKey && !gateway) {
        headers.Authorization = `Bearer ${req.apiKey}`;
    }
    if (!gateway) Object.assign(headers, req.includeHeaders);
    const messages = req.messages.map(message => 'sourceId' in message ? { role: message.role,
        content: message.images?.length ? [{ type: 'text', text: message.content }, ...message.images.map(url => ({ type: 'image_url', image_url: { url } }))] : message.content,
        ...(message.name ? { name: message.name } : {}) } : message.role === 'tool'
            ? { role: 'tool', content: message.content, tool_call_id: message.tool_call_id,
                ...(message.name ? { name: message.name } : {}),
                ...(gateway && message.isError ? { isError: message.isError } : {}) }
            : message);
    const completionBody = structuredClone({ ...req.parameters, model: req.model, messages, stream: req.stream ?? true, ...req.includeBody });
    excludeRequestFields(completionBody, req.excludeBody);

    const bodyPayload =
        gateway
            ? {
                  source: req.source,
                  provider: req.provider,
                  baseUrl: req.baseUrl,
                  apiKey: req.apiKey,
                  model: req.model,
                  messages,
                  parameters: req.parameters,
                  ...(req.useSystemPrompt !== undefined ? { useSystemPrompt: req.useSystemPrompt } : {}),
                  ...(req.promptNames ? { promptNames: req.promptNames } : {}),
                  stream: req.stream ?? true,
                  includeBody: req.includeBody, excludeBody: req.excludeBody, includeHeaders: req.includeHeaders,
              }
            : completionBody;

    const enableUsage = completionBody.stream === true && defaultStreamUsage(req);
    return withStreamUsage(JSON.stringify([baseUrl,req.source,req.model]),enableUsage,(include:boolean)=>platformFetch(targetUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(!include ? bodyPayload : gateway ? {...bodyPayload,includeBody:{...req.includeBody,stream_options:{include_usage:true}}} : {...bodyPayload,stream_options:{include_usage:true}}),
        signal: req.signal,
    }, false, true, req.prepareAndroidDraft),req.signal);
}

function extractBalancedJsonObjects(buffer: string, inArray: boolean, arrayStarted: boolean): {
    objects: string[];
    rest: string;
    arrayStarted: boolean;
    finished: boolean;
} {
    const objects: string[] = [];
    let idx = 0;
    let started = arrayStarted;
    let finished = false;
    const len = buffer.length;

    const skipWs = () => { while (idx < len && /\s/.test(buffer[idx])) idx++; };

    if (inArray && !started) {
        skipWs();
        if (idx < len) {
            if (buffer[idx] !== '[') throw new Error('LLM 接口返回了无法解析的流式数据');
            started = true;
            idx++;
        }
    }

    while (idx < len && !finished) {
        skipWs();
        if (idx >= len) break;
        if (inArray) {
            if (buffer[idx] === ',') { idx++; continue; }
            if (buffer[idx] === ']') { idx++; finished = true; break; }
        }
        if (buffer[idx] !== '{') throw new Error('LLM 接口返回了无法解析的流式数据');

        const start = idx;
        let depth = 0;
        let inString = false;
        let escaped = false;
        let complete = false;

        for (; idx < len; idx++) {
            const ch = buffer[idx];
            if (inString) {
                if (escaped) escaped = false;
                else if (ch === '\\') escaped = true;
                else if (ch === '"') inString = false;
                continue;
            }
            if (ch === '"') inString = true;
            else if (ch === '{') depth++;
            else if (ch === '}' && --depth === 0) {
                idx++;
                objects.push(buffer.slice(start, idx));
                complete = true;
                break;
            }
        }
        if (!complete) {
            idx = start;
            break;
        }
    }

    return { objects, rest: buffer.slice(idx), arrayStarted: started, finished };
}

function isSingleNonStreamingPacket(parsed: Record<string, any>, adapted: boolean): boolean {
    if (parsed.type === 'message' && Array.isArray(parsed.content)) return true;
    if (Array.isArray(parsed.output) && typeof parsed.type !== 'string') return true;
    if (!adapted && Array.isArray(parsed.choices) && parsed.choices.some((choice: any) => choice?.message && !choice?.delta)) return true;
    return false;
}

class InterruptedResponse extends Error {
    constructor() { super('模型回复传输中断（网络、后台限制或服务端提前关闭）。已收到的正文不会清空，未自动重试。'); }
}

export function replayBufferedReply(response: Response, source: string, stream: boolean, onToken: StreamCompletionRequest['onToken']) {
    const adapter = isGeminiSource(source) ? geminiReplyAdapter() : ['claude', 'anthropic'].includes(source) ? claudeReplyAdapter() : source === 'openai-responses' ? openAiResponsesReplyAdapter() : undefined;
    return readCompletionResponse(response, {stream, onToken, requireReplyText: true}, adapter);
}

async function readCompletionResponse(response: Response, req: Pick<StreamCompletionRequest,'stream'|'signal'|'onToken'|'onToolCall'|'onToolCallsDelta'|'requireReplyText'|'archiveResponse'|'onResponseData'>, adapt?: ReturnType<typeof geminiReplyAdapter>): Promise<CompletionResult> {
    if (req.archiveResponse && (!response.ok || !response.body)) {
        const {archiveFailure} = await import('./archive-response');
        if (!response.ok) {
            await response.body?.cancel().catch(()=>{});
            archiveFailure('ARCHIVE_HTTP',`摘要请求失败（HTTP ${response.status}）；请检查摘要连接。`);
        }
        archiveFailure('ARCHIVE_EMPTY','中转站返回空响应；本批未保存。');
    }
    if (!response.ok || !response.body) {
        const errText = await response.text().catch(() => response.statusText);
        throw new Error(`LLM 请求失败 (${response.status}): ${errText.slice(0, 240)}`);
    }

    const reader = response.body.getReader();
    const cancelReader = () => { void reader.cancel().catch(()=>{}); };
    const archiveSignal = req.archiveResponse ? req.signal : undefined;
    archiveSignal?.addEventListener('abort',cancelReader,{once:true});
    const readChunk = async () => {
        req.signal?.throwIfAborted();
        const chunk = await reader.read();
        req.signal?.throwIfAborted();
        if (chunk.value?.byteLength) req.onResponseData?.();
        return chunk;
    };
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let fullContent = '';
    let fullReasoning = '';
    let eventData: string[] = [];
    let finished = false;
    const requireTerminal = response.headers.get('x-tipsy-buffered-stream') === '1';
    let wholeMessage = false;
    let receivedMessage = false;
    let archiveRefusal = false;
    let finishReason: string | undefined;
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    let responseFormat: 'sse' | 'json-array' | 'json-object' | undefined = contentType.includes('text/event-stream') ? 'sse' : undefined;
    let arrayStarted = false;
    let reasoningSignature = '';
    const usage: CompletionUsage = {};
    const normalizeUsage = providerUsage();
    const captureUsage = (rawUsage: any) => {
        if (!rawUsage || typeof rawUsage !== 'object') return;
        const raw = normalizeUsage({usage:rawUsage});
        if (raw?.prompt_tokens !== undefined) usage.promptTokens = raw.prompt_tokens;
        if (raw?.completion_tokens !== undefined) usage.outputTokens = raw.completion_tokens;
        if (raw?.prompt_cache_hit_tokens !== undefined) usage.cachedTokens = raw.prompt_cache_hit_tokens;
        if (raw?.cache_write_tokens !== undefined) usage.cacheWriteTokens = raw.cache_write_tokens;
    };
    const toolCalls = new Map<number, CompletionToolCall>();
    const alternatives = new Map<number, CompletionCandidate & { tools: Map<number, CompletionToolCall> }>();

    const processPacket = (rawParsed: Record<string, any>, streamingChunk: boolean) => {
        if (!rawParsed || typeof rawParsed !== 'object') throw new Error('LLM 接口返回了无效的流式数据');
        const parsed: Record<string, any> = adapt ? adapt(rawParsed, streamingChunk) : rawParsed;
        if (parsed.error) throw new Error(`LLM 接口错误：${getCompletionError(parsed.error)}`);
        captureUsage(parsed.usage);
        const choice = parsed.choices?.find((choice: any) => !choice.index);
        for (const item of parsed.choices ?? []) if (item.index > 0) {
            const value = alternatives.get(item.index) ?? { content: '', reasoning: '', tools: new Map<number, CompletionToolCall>() };
            const delta = item.delta ?? item.message ?? {};
            if (item.finish_reason) value.finishReason = item.finish_reason;
            value.content += replyText(delta.content) || replyText(delta.refusal);
            value.reasoning += delta.reasoning_content ?? delta.reasoning ?? '';
            if (delta.reasoning_signature) value.reasoning_signature = (adapt ? '' : value.reasoning_signature ?? '') + delta.reasoning_signature;
            for (const [index, tool] of (delta.tool_calls ?? []).entries()) {
                const key = tool.index ?? index, saved = value.tools.get(key) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
                if (tool.id) saved.id = tool.id;
                saved.function.name += tool.function?.name ?? ''; saved.function.arguments += tool.function?.arguments ?? '';
                if (tool.thought_signature) saved.thought_signature = tool.thought_signature;
                value.tools.set(key, saved);
            }
            alternatives.set(item.index, value);
        }
        if (choice) {
            receivedMessage = true;
            if (!streamingChunk && choice.message) wholeMessage = true;
            finishReason = choice.finish_reason ?? finishReason;
        }
        const delta = choice?.delta ?? choice?.message ?? {};
        if (req.archiveResponse && delta.refusal) archiveRefusal = true;
        if (delta.reasoning_signature) reasoningSignature = (adapt ? '' : reasoningSignature) + delta.reasoning_signature;
        if (!toolCalls.size && delta.tool_calls?.length) req.onToolCall?.();
        for (const [index, item] of (delta.tool_calls ?? []).entries()) {
            const key = item.index ?? index;
            const call = toolCalls.get(key) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
            if (item.id) call.id = item.id;
            if (item.function?.name) call.function.name += item.function.name;
            if (item.function?.arguments) call.function.arguments += item.function.arguments;
            if (item.thought_signature) call.thought_signature = item.thought_signature;
            if (item.signature) call.signature = item.signature;
            if (item.extra_content) call.extra_content = item.extra_content;
            toolCalls.set(key, call);
        }
        if (delta.tool_calls?.length && req.onToolCallsDelta) {
            req.onToolCallsDelta([...toolCalls.entries()].sort(([a], [b]) => a - b).map(([, call]) => ({
                ...call,
                function: { ...call.function },
            })));
        }
        const contentPiece = replyText(delta.content) || replyText(delta.refusal);
        const reasoningPiece = typeof delta.reasoning_content === 'string' ? delta.reasoning_content
            : typeof delta.reasoning === 'string' ? delta.reasoning : '';
        if (contentPiece || reasoningPiece) {
            fullContent += contentPiece;
            fullReasoning += reasoningPiece;
            req.onToken(contentPiece, reasoningPiece);
        }
    };

    const readJson = (raw: any): CompletionResult => {
        if (Array.isArray(raw)) {
            for (const packet of raw) {
                if (!packet || typeof packet !== 'object') throw new Error('LLM 接口返回了无效的流式数据');
                processPacket(packet, true);
            }
        } else {
            const payload: Record<string, any> = adapt ? adapt(raw, false) : raw;
            if (payload?.error) throw new Error(`LLM 接口错误：${getCompletionError(payload.error)}`);
            captureUsage(payload?.usage);
            const choices = Array.isArray(payload?.choices) ? [...payload.choices].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)) : [];
            if (req.archiveResponse && (choices[0]?.message?.refusal || !choices[0]?.message)) return {content:'',reasoning:'',finishReason:choices[0]?.message?.refusal ? 'refusal' : choices[0]?.finish_reason};
            const candidates = choices.filter(choice => choice.message).map(choice => ({ ...candidateFrom(choice.message),
                ...(choice.finish_reason && { finishReason: choice.finish_reason }) }));
            if (!candidates.length && !req.requireReplyText) throw new Error('LLM 接口未返回回复消息');
            const first = withCandidates(candidates, req, choices[0]?.finish_reason, usage);
            if (first.tool_calls?.length) {
                req.onToolCall?.();
                req.onToolCallsDelta?.(first.tool_calls.map(call => ({ ...call, function: { ...call.function } })));
            }
            req.onToken(first.content, first.reasoning);
            return first;
        }
        if (!receivedMessage && !req.requireReplyText && !req.archiveResponse) throw new Error('LLM 接口未返回回复消息');
        const first = { content: fullContent, reasoning: fullReasoning, ...(finishReason && { finishReason }), ...(reasoningSignature ? { reasoning_signature: reasoningSignature } : {}),
            ...(toolCalls.size ? { tool_calls: [...toolCalls.entries()].sort(([a], [b]) => a - b).map(([, value]) => value) } : {}) };
        const candidates = [first, ...[...alternatives].sort(([a], [b]) => a - b).map(([, { tools, ...value }]) => ({ ...value,
            ...(tools.size ? { tool_calls: [...tools].sort(([a], [b]) => a - b).map(([, tool]) => tool) } : {}) }))];
        return withCandidates(candidates, req, finishReason, usage);
    };

    if (req.archiveResponse && !contentType.includes('text/event-stream')) {
        const {archiveFailure,jsonTailMissing} = await import('./archive-response');
        try {
            while (true) {
                const {done, value} = await readChunk();
                if (done) break;
                buffer += decoder.decode(value, {stream:true});
            }
        } finally { archiveSignal?.removeEventListener('abort',cancelReader); reader.releaseLock(); }
        const body = (buffer + decoder.decode()).trim();
        if (!body) archiveFailure('ARCHIVE_EMPTY','中转站返回空响应；本批未保存。');
        if (body.startsWith('<')) archiveFailure('ARCHIVE_HTML','中转站返回 HTML 网页而非模型响应；请检查摘要接口地址或代理状态。');
        if (/^(?:data:|event:|:)/.test(body)) return readCompletionResponse(new Response(body,{headers:{'Content-Type':'text/event-stream'}}),{...req,onResponseData:undefined},adapt);
        let packet;
        try {packet = JSON.parse(body);} catch (error) {archiveFailure(jsonTailMissing(body,error)?'ARCHIVE_TRUNCATED_JSON':'ARCHIVE_WIRE_JSON','中转站响应不是完整的 JSON（非 JSON 或传输中断）；本批未保存。',body);}
        if (packet === null || typeof packet !== 'object') archiveFailure('ARCHIVE_WIRE_FORMAT','中转站返回的 JSON 不是模型响应；请核对摘要连接的接口协议。');
        if (packet.error) {
            const detail = getCompletionError(packet.error);
            if (/content_filter|content.?policy|safety|内容拦截/i.test(detail+' '+packet.error.code)) archiveFailure('ARCHIVE_FILTER','摘要请求触发内容拦截；本批未保存。');
            archiveFailure('ARCHIVE_PROVIDER_ERROR','摘要服务返回错误而非模型回复；请检查摘要连接。',detail);
        }
        return readJson(packet);
    }
    if (req.stream === false && (contentType.includes('application/json') || contentType.split(';')[0].endsWith('+json'))) {
        try {
            reader.releaseLock();
            const raw = await response.json();
            req.signal?.throwIfAborted();
            return readJson(raw);
        } finally {
            try { await response.body?.cancel(); } catch { /* Preserve the original error. */ }
        }
    }

    const dispatch = () => {
        if (!eventData.length || finished) return;
        const dataStr = eventData.join('\n').trim();
        eventData = [];
        if (!dataStr) return;
        if (dataStr === '[DONE]') { finished = true; return; }
        let parsed: Record<string, any>;
        try { parsed = JSON.parse(dataStr); }
        catch { throw new Error('LLM 接口返回了无法解析的流式数据'); }
        processPacket(parsed, true);
    };
    const acceptLine = (line: string) => {
        if (!line) { dispatch(); return; }
        if (line.startsWith('data:')) {
            eventData.push(line.slice(5).replace(/^ /, ''));
        }
    };

    try {
        while (!finished) {
            req.signal?.throwIfAborted();
            const { done, value } = await readChunk().catch(error => {
                req.signal?.throwIfAborted();
                if (/响应体传输中断|长时间无数据|error decoding response body|network error|terminated/i.test(String(error))) throw new InterruptedResponse();
                throw error;
            });
            req.signal?.throwIfAborted();
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
            // Some relays mislabel SSE or stream JSON arrays/NDJSON without alt=sse.
            if (!responseFormat) {
                const first = buffer.trimStart()[0];
                if (!first && !done) continue;
                responseFormat = first === '[' ? 'json-array' : first === '{' ? 'json-object' : 'sse';
            }
            if (responseFormat === 'json-array' || responseFormat === 'json-object') {
                const extracted = extractBalancedJsonObjects(buffer, responseFormat === 'json-array', arrayStarted);
                buffer = extracted.rest;
                arrayStarted = extracted.arrayStarted;
                for (const rawObj of extracted.objects) {
                    let parsed: Record<string, any>;
                    try { parsed = JSON.parse(rawObj); }
                    catch { throw new Error('LLM 接口返回了无法解析的流式数据'); }
                    const streamingChunk = responseFormat === 'json-array' || !isSingleNonStreamingPacket(parsed, !!adapt);
                    processPacket(parsed, streamingChunk);
                }
                if (extracted.finished) { finished = true; break; }
                if (done) {
                    const trailing = buffer.trim();
                    if (trailing && !(responseFormat === 'json-array' && trailing === ']')) {
                        throw requireTerminal ? new InterruptedResponse() : new Error('LLM 接口返回了无法解析的流式数据');
                    }
                    break;
                }
                continue;
            }
            // Keep a trailing CR until the next chunk so a split CRLF remains one separator.
            let separator: RegExpExecArray | null;
            while (!finished && (separator = /\r\n|\n|\r(?!$)/.exec(buffer))) {
                acceptLine(buffer.slice(0, separator.index));
                buffer = buffer.slice(separator.index + separator[0].length);
            }
            if (done) {
                if (!finished && buffer) acceptLine(buffer.replace(/\r$/, ''));
                try { dispatch(); } catch (error) {
                    if (requireTerminal && error instanceof Error && error.message.includes('无法解析')) throw new InterruptedResponse();
                    throw error;
                }
                break;
            }
        }
        if (requireTerminal && !finished && (responseFormat === 'json-array' || !finishReason && !wholeMessage)) throw new InterruptedResponse();
        if (archiveRefusal) return {content:'',reasoning:'',finishReason:'refusal'};
        if (!receivedMessage && !req.requireReplyText && !req.archiveResponse) throw new Error('LLM 接口未返回回复消息');
        const first = { content: fullContent, reasoning: fullReasoning, ...(finishReason && { finishReason }), ...(reasoningSignature ? { reasoning_signature: reasoningSignature } : {}),
            ...(toolCalls.size ? { tool_calls: [...toolCalls.entries()].sort(([a], [b]) => a - b).map(([, value]) => value) } : {}) };
        const candidates = [first, ...[...alternatives].sort(([a], [b]) => a - b).map(([, { tools, ...value }]) => ({ ...value,
            ...(tools.size ? { tool_calls: [...tools].sort(([a], [b]) => a - b).map(([, tool]) => tool) } : {}) }))];
        return withCandidates(candidates, req, finishReason, usage);
    } finally {
        archiveSignal?.removeEventListener('abort',cancelReader);
        try { await reader.cancel(); } catch { /* Preserve the original request error. */ }
        reader.releaseLock();
    }
}

function getCompletionError(error: unknown): string {
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object' && 'message' in error) {
        return String(error.message);
    }
    return JSON.stringify(error);
}

const LS_PREFIX = 'tipsy_isle:v1:';
const SNAPSHOT_ENVELOPE = `${LS_PREFIX}snapshot_bundle`;
let storageQueue: Promise<void> = Promise.resolve();
type SnapshotHook = (snapshots: Record<string, any>, references?: Record<string, any>) => Promise<{ values: Record<string, unknown>; committed(): void }>;
let snapshotHook: SnapshotHook | undefined;
type LocalSnapshotHook = (snapshots: Record<string, unknown>, track: boolean, parkedChat?: string) => { values: Record<string, unknown>; committed(): void } | undefined;
let localSnapshotHook: LocalSnapshotHook | undefined;
export function registerSnapshotCommitHook(hook: SnapshotHook): void { snapshotHook = hook; }
export function registerLocalSnapshotHook(hook: LocalSnapshotHook): void { localSnapshotHook = hook; }
async function readGatewaySnapshot(collection: string): Promise<unknown> {
    const response = await fetch(`/api/tipsy-isle/kv/${encodeURIComponent(collection)}`);
    if (!response.ok) throw new Error(`读取 ${collection} 失败 (${response.status})`);
    return ((await response.json()) as { value: unknown }).value;
}

export const platformStorage = {
    async loadSnapshot<T>(collection: string, fallback: T): Promise<T> {
        // A previous save failure is reported to its caller. It must not prevent a
        // subsequent explicit reload/recovery from reading the last durable state.
        const task = storageQueue.catch(() => {}).then(async () => {
        const flavor = await detectRuntimeFlavor();
        let offlineBundle: Record<string, unknown> | null | undefined;
        const read = async (key: string): Promise<any> => {
        if (flavor === 'tauri-native' && window.__TAURI_INTERNALS__?.invoke) {
            return window.__TAURI_INTERNALS__.invoke<unknown>('tipsy_kv_get', { key });
        } else if (flavor === 'local-gateway') {
            return readGatewaySnapshot(key);
        }
        if (offlineBundle === undefined) {
            const bundled = globalThis.localStorage?.getItem(SNAPSHOT_ENVELOPE);
            if (bundled) {
                const snapshots = JSON.parse(bundled).snapshots;
                if (!snapshots || typeof snapshots !== 'object') throw new Error('保存的快照集合无效');
                offlineBundle = snapshots;
            } else offlineBundle = null;
        }
        if (offlineBundle) return offlineBundle[key];
        const raw = globalThis.localStorage?.getItem(`${LS_PREFIX}${key}`);
        return raw ? JSON.parse(raw) : null;
        };
        const value = await read(collection);
        const readMany = async (keys: string[]): Promise<Record<string, any>> => {
            if (flavor === 'tauri-native' && window.__TAURI_INTERNALS__?.invoke) {
                return window.__TAURI_INTERNALS__.invoke('tipsy_kv_get', { keys });
            }
            if (flavor === 'local-gateway') {
                const response = await fetch('/api/tipsy-isle/kv-batch', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ keys }),
                });
                if (!response.ok) throw new Error(`批量读取资源失败 (${response.status})，请重启本地网关`);
                return (await response.json()).values;
            }
            return Object.fromEntries(await Promise.all(keys.map(async key => [key, await read(key)])));
        };
        return value == null ? fallback : await decodeSnapshot(value, read, readMany, collection) as T;
        });
        storageQueue = task.then(() => {}, () => {});
        return task;
    },

    async saveSnapshot<T>(collection: string, value: T): Promise<void> {
        return platformStorage.saveSnapshots({ [collection]: value });
    },

    /** Serialize related snapshots at invocation and persist them in one transaction. */
    async saveSnapshots(snapshots: Record<string, unknown>, track = true, prepare?: SnapshotHook, parkedChat?: string): Promise<void> {
        const entries = Object.entries(snapshots);
        if (!entries.length) return;
        if (entries.some(([key, value]) => !key || ['__proto__', 'prototype', 'constructor'].includes(key) || value === undefined)) throw new Error('快照集合名称或值无效');
        const original = Object.fromEntries(entries.map(([key, value]) => [key,
            key === SYNC_KEY ? copySyncState(value as SyncState) : usesImmutableStorySnapshot(key) ? value : structuredClone(value)]));
        const task = storageQueue.catch(() => {}).then(async () => {
            const hook = prepare ? await prepare(original, snapshots) : track && snapshotHook ? await snapshotHook(original, snapshots) : undefined;
            const local = localSnapshotHook?.(snapshots, track, parkedChat);
            const encoded = await encodeSnapshots({ ...original, ...hook?.values, ...local?.values }, { ...snapshots, ...hook?.values, ...local?.values });
            const values = encoded.writes;
            const flavor = await detectRuntimeFlavor();
            if (flavor === 'tauri-native' && window.__TAURI_INTERNALS__?.invoke) {
                await window.__TAURI_INTERNALS__.invoke('tipsy_kv_set_many', { values });
            } else if (flavor === 'local-gateway') {
                const response = await fetch('/api/tipsy-isle/kv-batch', {
                    method: 'PUT', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ values }),
                });
                if (!response.ok) throw new Error(`保存快照集合失败 (${response.status})`);
            } else {
                if (!globalThis.localStorage) throw new Error('浏览器没有可用的持久存储');
                const previous = globalThis.localStorage.getItem(SNAPSHOT_ENVELOPE);
                const snapshots = previous ? JSON.parse(previous).snapshots : {};
                globalThis.localStorage.setItem(SNAPSHOT_ENVELOPE, JSON.stringify({ version: 1, snapshots: { ...snapshots, ...values } }));
            }
            encoded.committed(); hook?.committed(); local?.committed();
        });
        storageQueue = task;
        await task;
    },
};

export type {
    ChatMessageNode,
    NormalizedCharacterCard,
    NormalizedLorebook,
    NormalizedPreset,
    ThemePresetPackage,
};
