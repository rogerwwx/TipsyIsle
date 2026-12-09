import { z } from 'zod';
import type { TriviumDatabase, TriviumFailure } from '../../../packages/plugin-sdk/index.js';
import { nativeTriviumDatabase } from '../../core/native-runtime';
import { PluginApiError } from './errors';
import { untilAbort } from './abortable';
import { vmLimits } from './vm-protocol';

const protocol = z.enum(['console', 'documents', 'namedGraphs', 'quiver', 'pelorus', 'core']);
const identity = z.string().min(1).max(128);
const base = z.object({ database: z.string(), requestId: identity.optional(), timeoutMs: z.number().int().nonnegative().optional() });
const consoleOptions = z.record(z.string(), z.unknown()).optional();
const raw = base.extend({ protocol, consoleOptions, commandJson: z.string() }).strict();
const request = base.extend({ protocol, consoleOptions, command: z.object({ operation: z.string() }).passthrough() }).strict();
const tql = base.extend({ query: z.string() }).strict();

export async function databaseRpc(owner: string, databases: TriviumDatabase[], writable: boolean, method: string, input: unknown, signal: AbortSignal, code: string, nativeHook: boolean) {
    if (!nativeTriviumDatabase) throw new PluginApiError('UNAVAILABLE', '当前宿主未提供嵌入式 TriviumDB');
    let channel: z.infer<typeof protocol> | 'consoleEnvelope' = 'core', commandJson: string;
    const native = window.__TAURI_INTERNALS__!;
    if (method === 'cancel') {
        const { requestId } = z.strictObject({ requestId: identity }).parse(input);
        return native.invoke<boolean>('tipsy_tdb_cancel', { owner, requestId, writable }).catch((error: unknown) => {
            if (error && typeof error === 'object' && 'code' in error && error.code === 'TDB_READ_ONLY') throw new PluginApiError('PERMISSION_DENIED', '此阶段只能取消只读请求', error as TriviumFailure);
            throw error;
        });
    }
    const { database, requestId = crypto.randomUUID(), timeoutMs } = base.parse(input);
    let options: Record<string, unknown> | undefined;
    const declaration = databases.find(db => db.name === database);
    if (!declaration) throw new PluginApiError('PERMISSION_DENIED', '数据库未在插件清单中声明');
    switch (method) {
        case 'consoleRaw': {
            const args = base.extend({ requestJson: z.string(), consoleOptions }).strict().parse(input);
            channel = 'consoleEnvelope'; options = args.consoleOptions; commandJson = args.requestJson; break;
        }
        case 'requestRaw': {
            const args = raw.parse(input); channel = args.protocol; options = args.consoleOptions; commandJson = args.commandJson; break;
        }
        case 'request': {
            const args = request.parse(input); channel = args.protocol; options = args.consoleOptions; commandJson = JSON.stringify(args.command); break;
        }
        case 'query': {
            const { query, parameters } = tql.extend({ parameters: z.record(z.string(), z.unknown()).optional() }).parse(input);
            commandJson = JSON.stringify({ operation: method, query, parameters }); break;
        }
        case 'prepare': case 'mutate': {
            if (method === 'mutate' && !writable) throw new PluginApiError('PERMISSION_DENIED', '当前调用没有 TriviumDB 写权限');
            commandJson = JSON.stringify({ operation: method, query: tql.parse(input).query }); break;
        }
        default: throw new PluginApiError('INVALID_ARGUMENT', '未知的 TriviumDB 接口');
    }
    const { Channel } = await import('@tauri-apps/api/core');
    const { callVm } = await import('./vm-client');
    signal.throwIfAborted();
    const onHook = new Channel<{ token: string; name: string; stage: string; value: unknown }>();
    onHook.onmessage = async ({ token, ...input }) => {
        let result: unknown;
        try { result = { value: await callVm({ mode: 'tdbHook', code, input }, signal) }; }
        catch (e) { result = { error: e instanceof Error ? e.message : '检索钩子执行失败' }; }
        if (new TextEncoder().encode(JSON.stringify(result)).length > vmLimits.packet) result = { error: '检索钩子结果超过传输上限' };
        await native.invoke('tipsy_tdb_hook_answer', { token, result }).catch(() => {});
    };
    const cancel = () => { void native.invoke('tipsy_tdb_cancel', { owner, requestId, writable }).catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
        const operation = native.invoke<string>('tipsy_tdb_request', {
            requestId, onHook, job: { owner, declaration, destinations: databases, writable, nativeHook, timeoutMs, consoleOptions: options, protocol: channel, commandJson },
        }).catch((error: unknown) => {
            if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && 'message' in error) {
                const code = error.code === 'TDB_READ_ONLY' ? 'PERMISSION_DENIED'
                    : ['TDB_CONSOLE_RESPONSE_TOO_LARGE', 'TDB_QUERY_BUDGET'].includes(error.code) ? 'QUOTA_EXCEEDED'
                    : error.code === 'TDB_QUERY_CANCELLED' ? 'CANCELLED' : error.code === 'TDB_QUERY_DEADLINE_EXCEEDED' ? 'TIMEOUT' : 'HOST_ERROR';
                throw new PluginApiError(code, String(error.message), error as TriviumFailure);
            }
            throw new PluginApiError('UNAVAILABLE', '无法连接本机 TriviumDB');
        });
        const result = await untilAbort(operation, signal);
        if (method === 'requestRaw' || method === 'consoleRaw') return result;
        const value = JSON.parse(result);
        return method === 'prepare' ? { ...value, database, query: tql.parse(input).query } : value;
    } finally { signal.removeEventListener('abort', cancel); }
}
