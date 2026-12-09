import variant from '@jitl/quickjs-wasmfile-release-sync';
import wasmUrl from '@jitl/quickjs-wasmfile-release-sync/wasm?url';
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSDeferredPromise, type QuickJSHandle } from 'quickjs-emscripten-core';
import { guestExports } from '../../../packages/plugin-sdk/package-format.mjs';
import { isPromptMode, vmLimits, type VmJob, type VmRequest, type VmResponse } from './vm-protocol';

const host = self as unknown as DedicatedWorkerGlobalScope;
const post = (data: VmResponse) => host.postMessage(data);
let module: ReturnType<typeof newQuickJSWASMModuleFromVariant> | undefined;
let answer: ((data: Extract<VmRequest, { kind: 'answer' }>) => void) | undefined;

import { prepare } from './guest-api';

async function run(job: VmJob) {
    const qjs = await (module ??= newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmLocation: new URL(wasmUrl, host.location.href).href })));
    const runtime = qjs.newRuntime();
    runtime.setMemoryLimit(vmLimits.memory);
    runtime.setMaxStackSize(vmLimits.stack);
    let remaining: number = isPromptMode(job.mode)
        ? vmLimits.contributionCpu
        : job.mode === 'job'
            ? vmLimits.jobCpu
            : vmLimits.cpu;
    let deadline = Infinity;
    runtime.setInterruptHandler(() => performance.now() >= deadline);
    const withCpu = <T>(run: () => T): T => {
        const start = performance.now(); deadline = start + remaining;
        try { return run(); }
        finally { remaining -= performance.now() - start; deadline = Infinity; }
    };
    const vm = runtime.newContext();
    const handles: QuickJSHandle[] = [];
    const own = (handle: QuickJSHandle) => (handles.push(handle), handle);
    const waiting = new Map<number, QuickJSDeferredPromise>();
    let requests = 0;
    const text = (handle: QuickJSHandle) => {
        if (vm.typeof(handle) !== 'string') throw new Error('插件返回值必须可序列化');
        const value = vm.getString(handle);
        if (value.length > vmLimits.packet) throw new Error('插件消息超过大小限制');
        return value;
    };
    try {
        const bridge = own(vm.newFunction('tipsyRpc', (method, args) => {
            if (['migrate','verify','tdbHook','personaImage','indexReferences','mediaLabels','prepareAttachment','compileAttachment'].includes(job.mode)) throw new Error('此阶段不允许调用宿主');
            if (++requests > vmLimits.rpcCalls) throw new Error('插件操作超过接口调用次数限制');
            const data = { kind: 'rpc' as const, id: requests, method: text(method), args: text(args) };
            const deferred = vm.newPromise();
            waiting.set(requests, deferred);
            post(data);
            return deferred.handle;
        }));
        vm.setProp(vm.global, '__tipsy_bridge__', bridge);
        const result = withCpu(() => {
            const runner = own(vm.unwrapResult(vm.evalCode(prepare, 'tipsy-sdk.js')));
            if (job.mode === 'migrate' || job.mode === 'tdbHook' || job.mode==='mediaLabels' || isPromptMode(job.mode)) {
                // Read-only tasks do not observe device time or ambient randomness.
                vm.unwrapResult(vm.evalCode(`Date.now = () => 0; globalThis.Date = undefined; Math.random = () => { throw new Error('此阶段不提供随机数'); };`, 'tipsy-deterministic.js')).dispose();
            }
            vm.unwrapResult(vm.evalCode(job.code, 'plugin-entry.js')).dispose();
            return own(vm.unwrapResult(vm.callFunction(runner, vm.undefined, own(vm.getProp(vm.global, guestExports)), own(vm.newString(job.mode)),
                own(vm.newString(JSON.stringify(job.input))), own(vm.newString(JSON.stringify(job.api ?? null))))));
        });
        for (;;) {
            withCpu(() => {
                const maxPendingJobs = job.mode === 'job' ? 2048 : 512;
                let executed = 0;
                while (runtime.hasPendingJob()) {
                    executed += vm.unwrapResult(runtime.executePendingJobs(32));
                    if (executed > maxPendingJobs || performance.now() >= deadline) throw new Error('插件任务超过计算配额');
                }
            });
            if (remaining <= 0) throw new Error('插件任务超过计算配额');
            const state = vm.getPromiseState(result);
            if (state.type === 'fulfilled') {
                if (waiting.size) throw new Error('插件必须等待所有宿主调用完成');
                try { return text(state.value); }
                finally { if (!state.notAPromise) state.value.dispose(); }
            }
            if (state.type === 'rejected') withCpu(() => vm.unwrapResult(state));
            if (!waiting.size) throw new Error('插件异步任务没有可等待的宿主调用');
            await new Promise<void>((resolve, reject) => {
                answer = data => {
                    const deferred = waiting.get(data.id);
                    if (!deferred) return;
                    waiting.delete(data.id);
                    try {
                        withCpu(() => {
                            const value = vm.newString('error' in data ? JSON.stringify(data.error) : data.value);
                            try { if ('error' in data) deferred.reject(value); else deferred.resolve(value); }
                            finally { value.dispose(); }
                        });
                        resolve();
                    } catch (error) { reject(error); }
                    finally { deferred.dispose(); }
                };
            });
        }
    } finally {
        answer = undefined;
        for (const deferred of waiting.values()) deferred.dispose();
        for (const handle of handles.reverse()) handle.dispose();
        try { vm.dispose(); } finally { runtime.dispose(); }
    }
}

host.onmessage = (event: MessageEvent<VmRequest>) => {
    const data = event.data;
    const failure = (error: unknown) => post({ kind: 'done', error: (error instanceof Error ? error.message : String(error)).slice(0, 1200) || '插件执行失败' });
    if (data.kind === 'answer') { try { answer?.(data); } catch (error) { failure(error); } return; }
    void run(data.job).then(value => post({ kind: 'done', value }), failure);
};
