import { diagnosticsStore, flushDiagnostics, recordDiagnostic } from './diagnostics';

/** Installed clients own an embedded author host; web keeps its existing service. */
export let compatibilityOrigin = 'http://127.0.0.1:5181';
export let nativeAppUpdates = false;
let initialization: Promise<void> | undefined;
export function isNativeRuntime(): boolean {
    return typeof window !== 'undefined' && !!window.__TAURI_INTERNALS__?.invoke;
}
export function initializeNativeRuntime(): Promise<void> {
    if (!isNativeRuntime()) return Promise.resolve();
    return initialization ??= window.__TAURI_INTERNALS__!.invoke<{ compatibilityOrigin: string; appUpdates?: boolean;
        rendererExit?: { at: number; didCrash: boolean; priority: number } }>('tipsy_runtime_info')
        .then(info => {
            compatibilityOrigin = info.compatibilityOrigin; nativeAppUpdates = info.appUpdates === true; document.documentElement.dataset.native = 'true';
            const exit = info.rendererExit;
            if (exit && Number.isFinite(exit.at) && typeof exit.didCrash === 'boolean') {
                const detail = `退出时间：${new Date(exit.at).toLocaleString('zh-CN', { hour12: false })}；${exit.didCrash ? '渲染进程崩溃，可能与内存耗尽或 WebView 异常有关' : '渲染进程被系统终止'}。`;
                if (!diagnosticsStore.getState().entries.some(entry => entry.code === 'WEBVIEW_RENDERER_EXIT' && entry.detail === detail)) {
                    recordDiagnostic('启动', '恢复上次页面退出记录', '失败', { code: 'WEBVIEW_RENDERER_EXIT', detail });
                    flushDiagnostics();
                }
            }
        })
        .catch(error => { initialization = undefined; throw error; });
}
/** Keep the existing streaming parser and cancellation semantics across platforms. */
export async function platformFetch(input: string, init?: RequestInit): Promise<Response> {
    if (!isNativeRuntime()) return fetch(input, init);
    const native = await import('@tauri-apps/plugin-http');
    return native.fetch(input, init);
}
