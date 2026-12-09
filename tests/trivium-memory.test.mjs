import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({
    stdin: { contents: `export { default as plugin } from './examples/plugins/trivium-memory/main.ts';
        export { storyPage, storyMessage, messageRef } from './src/plugins/native/story-port.ts';
        export { indexRpc } from './src/plugins/native/index-client.ts';
        export { initializeNativeRuntime } from './src/core/native-runtime.ts';`, resolveDir: process.cwd() },
    bundle: true, write: false, platform: 'node', format: 'esm',
});
const { plugin, storyPage, storyMessage, messageRef, indexRpc, initializeNativeRuntime } = await import(
    `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);

test('全文集合受能力声明约束并将取消通知原生查询', async () => {
    const binding = [{ collection: 'memory', backend: 'triviumdb-bm25' }];
    const input = { collection: 'memory', text: '钥匙', limit: 3 };
    const controller = new AbortController();
    assert.throws(() => indexRpc('签名身份', 'search', input, controller.signal, binding), { code: 'UNAVAILABLE' });
    const calls = [];
    let finish;
    globalThis.window = { __TAURI_INTERNALS__: { invoke: async (command, args) => {
        if (command === 'tipsy_runtime_info') return { triviumIndex: true };
        calls.push({ command, args });
        if (command === 'tipsy_index_run') return new Promise(resolve => { finish = resolve; });
    } } };
    globalThis.document = { documentElement: { dataset: {} } };
    try {
        await initializeNativeRuntime();
        assert.throws(() => indexRpc('签名身份', 'search', { ...input, vector: [1] }, controller.signal, binding), { code: 'INVALID_ARGUMENT' });
        const search = indexRpc('签名身份', 'search', input, controller.signal, binding);
        controller.abort();
        await assert.rejects(search, { name: 'AbortError' });
        assert.deepEqual(calls.map(item => item.command), ['tipsy_index_run', 'tipsy_index_cancel']);
        assert.equal(calls[0].args.requestId, calls[1].args.requestId);
        assert.deepEqual(calls[0].args.job, { ...input, owner: '签名身份', kind: 'search' });
        finish([]);
    } finally {
        delete globalThis.window;
        delete globalThis.document;
    }
});

function node(id, floor, content, swipe = 0) {
    return { id, floor, content, role: 'user', speakerName: '玩家', activeSwipeIndex: swipe, swipes: swipe ? ['旧候选', content] : [content] };
}

test('分支切换、编辑、重新生成及按候选隐藏后，迟到的索引命中只注入仍有效的原文', async () => {
    const ancestor = node('opening', 0, '银钥匙刻有海棠。');
    const old = node('edited', 1, '银钥匙在井里。');
    const branch = node('branch-a', 2, '银钥匙在北塔。');
    const swiped = node('swiped', 3, '银钥匙由船长保管。');
    const hidden = node('hidden', 4, '银钥匙藏在暗门。');
    const latest = node('question', 5, '银钥匙在哪里？');
    const route = { chatId: 'chat', routeId: 'a' };
    const view = { path: [ancestor, old, branch, swiped, hidden, latest] };
    const documents = new Map();
    const api = {
        context: { route },
        host: { capabilities: async () => ({ features: ['index.triviumdb-bm25'] }) },
        story: {
            readMessages: async ({ before, limit }) => storyPage(view, before, limit),
            getMessage: async ref => storyMessage(view, ref),
        },
        index: {
            put: async batch => batch.documents.forEach(row => documents.set(row.id, row)),
            remove: async batch => batch.ids.forEach(id => documents.delete(id)),
            search: async () => [...documents.values()].map(row => ({ ...row, excerpt: row.text, score: 1 })),
        },
    };
    await plugin.onStoryChange(api);
    assert.equal(documents.size, 6);

    route.routeId = 'b';
    view.path = [ancestor, node('edited', 1, '烛台已移走。'), node('branch-b', 2, '南塔开门了。'),
        node('swiped', 3, '新候选。', 1), hidden, latest];
    view.chatMetadata = { tipsy_host_hidden_messages: { [messageRef(hidden).swipeId]: true } };
    const input = { route, history: { last: messageRef(latest) }, maxTokens: 1024 };
    const response = await plugin.beforeScan(api, input);
    assert.deepEqual(response.injections, [{ text: '相关剧情回忆\n「银钥匙刻有海棠。」', role: 'user', position: 'beforePrompt', scan: false }]);

    route.chatId = '另一会话';
    assert.equal(await plugin.beforeScan(api, input), undefined);
    view.path = [];
    await plugin.onStoryChange(api);
    assert.equal(documents.size, 0);
});
