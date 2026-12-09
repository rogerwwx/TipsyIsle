import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import variant from '@jitl/quickjs-wasmfile-release-sync';
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';

const bundle = await build({
    stdin: { contents: `export { databaseRpc } from './src/plugins/native/tdb-client.ts';
        export { initializeNativeRuntime } from './src/core/native-runtime.ts';
        export { prepare } from './src/plugins/native/guest-api.ts';`, resolveDir: process.cwd() },
    bundle: true, write: false, platform: 'node', format: 'esm',
});
const { databaseRpc, initializeNativeRuntime, prepare } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);

test('宿主根据签名清单选库并传递原始整数、权限和内核错误', async () => {
    const calls = [], db = { name: 'memory', dimension: 2, dtype: 'u64' };
    const controller = new AbortController();
    const rpc = (method, input, writable = true) => databaseRpc('作者签名', [db], writable, method, input, controller.signal, '', false);
    let failure;
    globalThis.window = { __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        invoke: async (command, args) => {
            if (command === 'tipsy_runtime_info') return { triviumDatabase: true };
            calls.push({ command, args });
            if (failure) throw failure;
            return args.job.commandJson;
        },
    } };
    globalThis.document = { documentElement: { dataset: {} } };
    try {
        await initializeNativeRuntime();
        const commandJson = '{"operation":"get","id":18446744073709551614}';
        assert.equal(await rpc('requestRaw', { protocol: 'core', database: 'memory', commandJson }, false), commandJson);
        assert.equal(calls[0].args.job.writable, false);
        assert.deepEqual(calls[0].args.job.declaration, db);
        assert.equal(calls[0].args.job.owner, '作者签名');
        await assert.rejects(rpc('query', { database: '../其他库', query: 'MATCH (n) RETURN n' }), { code: 'PERMISSION_DENIED' });
        await assert.rejects(rpc('mutate', { database: 'memory', query: 'CREATE (n)' }, false), { code: 'PERMISSION_DENIED' });
        await assert.rejects(rpc('mutate', { database: 'memory', query: 'CREATE (n)', parameters: { who: '甲' } }));
        failure = { schema_version: 1, code: 'TDB_QUERY_SYNTAX', message: '语法错误', details: { column: 3 } };
        await assert.rejects(rpc('query', { database: 'memory', query: '错误语句' }), error => error.tdb?.details.column === 3 && error.tdb.code === failure.code);
    } finally { delete globalThis.window; delete globalThis.document; }
});

test('真实 QuickJS 插件 SDK 绑定预编译参数、只读阶段与同步检索回调', async () => {
    const module = await newQuickJSWASMModuleFromVariant(variant);
    const vm = module.newContext();
    const calls = [];
    const bridge = vm.newFunction('bridge', (method, args) => {
        calls.push([vm.getString(method), JSON.parse(vm.getString(args))]);
        return vm.newString('{"rowCount":1,"rows":[{"value":"月光"}],"columns":["value"]}');
    });
    vm.setProp(vm.global, '__tipsy_bridge__', bridge); bridge.dispose();
    try {
        const code = `const runner = ${prepare};
            const plugin = { default: {
                commands: { test: async api => (await api.tdb.executePrepared({ prepared: { database: 'memory', query: 'MATCH (n) RETURN $who AS value' }, parameters: { who: '月光' } })).rows },
                beforeScan: api => ({ write: typeof api.tdb.mutate, read: typeof api.tdb.query }),
                tdbHooks: { rank: { onPostSearch: hits => hits.slice(0, 1), onRerank: async () => [] } }
            }};
            globalThis.run = (mode, input) => runner(plugin, mode, JSON.stringify(input), JSON.stringify({ hostApi: '1.2.0' }));`;
        vm.unwrapResult(vm.evalCode(code)).dispose();
        const run = (mode, input) => {
            const promise = vm.unwrapResult(vm.evalCode(`run(${JSON.stringify(mode)},${JSON.stringify(input)})`));
            try {
                vm.unwrapResult(vm.runtime.executePendingJobs());
                const state = vm.getPromiseState(promise);
                if (state.type === 'rejected') vm.unwrapResult(state);
                assert.equal(state.type, 'fulfilled');
                try { return JSON.parse(vm.getString(state.value)); }
                finally { state.value.dispose(); }
            } finally { promise.dispose(); }
        };
        assert.deepEqual(run('command', { id: 'test' }), [{ value: '月光' }]);
        assert.deepEqual(calls[0], ['tdb.query', { database: 'memory', query: 'MATCH (n) RETURN $who AS value', parameters: { who: '月光' } }]);
        assert.deepEqual(run('beforeScan', {}), { write: 'undefined', read: 'function' });
        const hits = [{ id: '9007199254740993', score: 1 }, { id: '2', score: 0.5 }];
        assert.deepEqual(run('tdbHook', { name: 'rank', stage: 'onPostSearch', value: hits }), hits.slice(0, 1));
        assert.throws(() => run('tdbHook', { name: 'rank', stage: 'onRerank', value: [] }), /同步/);
    } finally { vm.dispose(); }
});
