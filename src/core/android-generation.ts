import { recordDiagnostic } from './diagnostics';

export const androidGenerationAvailable = () => typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__?.invoke && /Android/i.test(navigator.userAgent);
type Action = 'story' | 'image' | 'end' | 'status' | 'battery' | 'details' | 'notifications' | 'progress';
export const backgroundControl = (action: Action, key?: string, value?: number) => window.__TAURI_INTERNALS__!.invoke<{ notifications: boolean; unrestricted: boolean }>('tipsy_generation_control', { action, key, value });

export function holdGeneration(kind: 'story' | 'image') {
    if (!androidGenerationAvailable()) return Object.assign(() => Promise.resolve(), { progress: (_tokens: number) => {} });
    const key = crypto.randomUUID();
    const lease = backgroundControl(kind, key).then(() => true, () => {
        recordDiagnostic('生成', '后台运行保护', '失败', { code: 'FGS_START_DENIED', stage: '启动前台服务' });
        return false;
    });
    let ended = false, pending: ReturnType<typeof setTimeout> | undefined, latest = 0;
    return Object.assign(async () => {
        if (ended) return;
        ended = true;
        clearTimeout(pending);
        if (await lease) await backgroundControl('end', key).catch(() => recordDiagnostic('生成', '后台运行保护', '失败', { code: 'FGS_STOP_FAILED' }));
    }, { progress(tokens: number) {
        if (ended || !Number.isFinite(tokens)) return;
        latest = Math.max(latest, Math.ceil(tokens));
        pending ??= setTimeout(async () => {
            pending = undefined;
            if (await lease && !ended) await backgroundControl('progress', key, latest).catch(() => {});
        }, 1500);
    } });
}

export type PrepareDraft = (id: string) => Promise<boolean>;

export async function bufferedModelFetch(url: string, init: RequestInit, prepareDraft?: PrepareDraft): Promise<Response> {
    const invoke = window.__TAURI_INTERNALS__!.invoke;
    const id = crypto.randomUUID(), signal = init.signal;
    signal?.throwIfAborted();
    const headers = new Headers(init.headers);
    let body: string | undefined, multipart: string | undefined;
    if (init.body instanceof FormData) {
        const request = new Request(url, init);
        headers.set('content-type', request.headers.get('content-type')!);
        const bytes = new Uint8Array(await request.arrayBuffer());
        const chunks: string[] = [];
        for (let offset = 0; offset < bytes.length; offset += 24576) chunks.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576))));
        multipart = chunks.join('');
    } else if (typeof init.body === 'string') body = init.body;
    else if (init.body != null) throw new Error('不支持的生成请求类型');
    signal?.throwIfAborted();
    let offset = 0, closed = false;
    const closeNative = () => void invoke('tipsy_stream_close', { id }).catch(() => {});
    const close = () => {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', close);
        closeNative();
    };
    signal?.addEventListener('abort', close, { once: true });
    try {
        const retain = prepareDraft ? await prepareDraft(id) : false;
        signal?.throwIfAborted();
        const head = await invoke<{ status: number; mime: string }>('tipsy_stream_start', { id, url, method: init.method ?? 'GET', follow: !init.redirect || init.redirect === 'follow', retain, headers: Object.fromEntries(headers), body, multipart });
        if (signal?.aborted) { closeNative(); signal.throwIfAborted(); }
        if ([204, 205, 304].includes(head.status)) { close(); return new Response(null, { status: head.status }); }
        const stream = new ReadableStream<Uint8Array>({ async pull(controller) {
            try {
                signal?.throwIfAborted();
                const packet = await invoke<ArrayBuffer>('tipsy_stream_read', { id, offset });
                signal?.throwIfAborted();
                const bytes = new Uint8Array(packet);
                if (!bytes.length) { controller.close(); close(); return; }
                offset += bytes.length;
                controller.enqueue(bytes);
            } catch (error) { controller.error(signal?.aborted ? signal.reason : new Error(String(error))); close(); }
        }, cancel: close });
        return new Response(stream, { status: head.status, headers: { 'content-type': head.mime, 'x-tipsy-buffered-stream': '1' } });
    } catch (error) { close(); signal?.throwIfAborted(); throw new Error(String(error)); }
}
