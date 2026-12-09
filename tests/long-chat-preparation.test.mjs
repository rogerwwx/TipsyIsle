import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

test('chapter saves reuse unchanged long entries without deferring writes or altering previous snapshots', async context => {
    const compiled = await build({ entryPoints: ['src/core/snapshot-codec.ts'], bundle: true, platform: 'node', format: 'esm', write: false });
    const { encodeSnapshots, decodeSnapshot } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString('base64')}`);
    const entries = Array.from({length: 153}, (_, index) => ({ uid: index, content: `chapter-${index}:`.repeat(350), disabled: false }));
    const state = rows => ({ workspace_snapshot: { storyWorldbooks: [{ name: 'chapters', entries: rows }], messages: [] } });
    const initial = await encodeSnapshots(state(entries));
    const db = { ...initial.writes }; initial.committed();
    const changed = [...entries]; changed[41] = { ...entries[41], disabled: true };
    const candidate = state(changed);
    const failed = await encodeSnapshots(candidate);
    const retry = await encodeSnapshots(candidate);
    assert.deepEqual(retry.writes, failed.writes);
    const text = JSON.stringify(retry.writes);
    assert.ok(!text.includes(entries[42].content)); assert.ok(text.includes(entries[41].content));
    context.diagnostic(`153 long entries: initial ${Buffer.byteLength(JSON.stringify(initial.writes))} bytes; one chapter change ${Buffer.byteLength(text)} bytes`);
    Object.assign(db, retry.writes); retry.committed();
    for (const [root, rows] of [[initial.writes.workspace_snapshot, entries], [retry.writes.workspace_snapshot, changed]]) {
        assert.deepEqual((await decodeSnapshot(root, async key => db[key])).storyWorldbooks, state(rows).workspace_snapshot.storyWorldbooks);
    }
});

test('100-floor compatibility projection keeps unrelated floors off the wire during chapter updates', async context => {
    const directory = resolve('node_modules/.cache');
    await mkdir(directory, { recursive: true });
    const outfile = resolve(directory, `worldbook-path-${randomUUID()}.mjs`);
    const storage = new Map();
    context.mock.method(globalThis, 'fetch', async () => ({ ok: false }));
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } });
    try {
        await build({ stdin: { contents: `
            export { workspaceCompatibilitySnapshot as snapshot } from './src/compatibility/workspace-host';
            export { requestWorldbook } from './src/compatibility/worldbook-host';
            export { writeHelperWorldbook } from './src/store/workspace/library-actions';
            export { captureMessageSnapshot, sealBranchPoint } from './src/store/workspace/branches';
            export { copyHelperEntries } from './src/compatibility/worldbook-copy';
            export { workspaceStore } from './src/store/workspace/state';
            export { scopedVariableStore } from './src/store/scoped-variable-store';
            export { normalizeLorebook, normalizeCharacterCard } from './src/pipeline/normalizer';`, resolveDir: process.cwd() }, outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external',
            plugins: [{ name: 'raw', setup(plugin) {
                plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: args.path, namespace: 'raw' }));
                plugin.onLoad({ filter: /.*/, namespace: 'raw' }, () => ({ contents: 'export default ""' }));
            } }] });
        const api = await import(pathToFileURL(outfile).href);
        let book = api.normalizeLorebook({ name: 'chapters', entries: Array.from({ length: 153 }, (_, uid) => ({ uid, comment: `entry ${uid}`, content: 'text '.repeat(150) })) });
        if (process.env.TIPSY_PERF_CARD) {
            const bytes = await readFile(process.env.TIPSY_PERF_CARD);
            const start = bytes.indexOf('chara\0') + 6;
            const card = api.normalizeCharacterCard(JSON.parse(Buffer.from(bytes.subarray(start, start + bytes.readUInt32BE(start - 14) - 6).toString(), 'base64').toString()));
            book = card.characterBook ?? card.embeddedLorebook;
            api.workspaceStore.setState({ activeCharacterId: card.id, characters: [card], storyCharacter: card });
        }
        const memoryExtra = { unrelated: Array.from({ length: 600 }, (_, index) => ({ index, text: 'compatibility history' })) };
        const messages = Array.from({ length: 100 }, (_, floor) => {
            const content = floor % 2 ? `floor ${floor}: ordinary text` : `<now_plot>floor ${floor}: ordinary text</now_plot>`, variables = { stat_data: { floor, rows: Array(200).fill(floor) } };
            return { id: `floor${floor}`, floor, parentId: floor ? `floor${floor - 1}` : null, role: floor % 2 ? 'user' : 'assistant', content, swipes: [content], activeSwipeIndex: 0, extra: { ...memoryExtra, bbs_leaf: { id: `leaf${floor}`, delta: {} }, swipeVariables: { 0: variables } } };
        });
        api.workspaceStore.setState({ messages, activeChatId: 'benchmark', activeLeafId: messages.at(-1).id, storyWorldbooks: [book], activeLorebookIds: [book.id] });
        let historyReads = 0;
        const checkpoint = { continuation: { get worldbooks() { historyReads++; return [book]; } } };
        const sealed = messages.map(node => ({ ...node, branchStates: { first: checkpoint }, branchBases: { first: checkpoint } }));
        api.workspaceStore.setState({ messages: sealed });
        const changedBook = { ...book, entries: book.entries.map((entry, index) => index ? entry : { ...entry, disabled: !entry.disabled }) };
        let notifications = 0;
        const unsubscribe = api.workspaceStore.subscribe((next, previous) => {
            notifications++; assert.equal(next.messages, sealed); assert.equal(next.storyWorldbooks[0], changedBook); assert.equal(previous.storyWorldbooks[0], book);
        });
        const writeStart = performance.now();
        api.writeHelperWorldbook(changedBook);
        const writeElapsed = performance.now() - writeStart;
        unsubscribe();
        context.diagnostic(`One chapter change, 100 sealed floors: ${historyReads} historical worldbook visits, ${writeElapsed.toFixed(1)} ms, ${notifications} synchronous notification`);
        assert.equal(notifications, 1);
        assert.equal(historyReads, 0);
        const beforeLibrary = api.workspaceStore.getState();
        const other = { ...book, id: 'unrelated', name: 'unrelated' };
        const linked = { id: 'library-test', characterBook: book, embeddedLorebook: book };
        api.workspaceStore.setState({ storyWorldbooks: undefined, lorebooks: [book, other], characters: [linked] });
        const release = api.workspaceStore.holdWrites();
        api.writeHelperWorldbook(changedBook);
        api.writeHelperWorldbook({ ...other, name: 'updated' });
        assert.equal(api.workspaceStore.getState().lorebooks[0], book);
        assert.equal(release()(), 2);
        const library = api.workspaceStore.getState();
        assert.equal(library.lorebooks[0], changedBook);
        assert.equal(library.lorebooks[1].name, 'updated');
        assert.equal(library.characters[0].characterBook, changedBook);
        assert.equal(library.characters[0].embeddedLorebook, changedBook);
        assert.equal(linked.embeddedLorebook, book);
        assert.equal(historyReads, 0);
        api.workspaceStore.setState({ characters: beforeLibrary.characters, lorebooks: beforeLibrary.lorebooks });
        const tail = sealed.at(-1), key = `${tail.id}:0`;
        const captureStart = performance.now();
        api.captureMessageSnapshot(tail.id);
        const captured = api.workspaceStore.getState().messages;
        context.diagnostic(`Capture current floor: ${historyReads} historical worldbook visits, ${(performance.now() - captureStart).toFixed(1)} ms`);
        assert.equal(historyReads, 0);
        assert.ok(captured.slice(0, -1).every((node, index) => node === sealed[index]));
        assert.equal(tail.branchStates[key], undefined);
        assert.equal(captured.at(-1).branchStates.first, checkpoint);
        assert.equal(captured.at(-1).branchStates[key].reply.extra, tail.extra);
        api.sealBranchPoint();
        const firstSeal = api.workspaceStore.getState().messages.at(-1);
        assert.equal(firstSeal.branchBases[key], firstSeal.branchStates[key]);
        const heldSeal = api.workspaceStore.holdWrites();
        api.workspaceStore.setState({ messages: api.workspaceStore.getState().messages.map(node => node === firstSeal ? { ...node, branchLabel: 'queued change' } : node) });
        api.sealBranchPoint();
        heldSeal()();
        const secondSeal = api.workspaceStore.getState().messages.at(-1);
        assert.equal(secondSeal.branchLabel, 'queued change');
        assert.equal(secondSeal.branchBases[key], firstSeal.branchBases[key]);
        assert.notEqual(secondSeal.branchStates[key], firstSeal.branchStates[key]);
        api.sealBranchPoint(true);
        const replaced = api.workspaceStore.getState().messages.at(-1);
        assert.equal(replaced.branchBases[key], replaced.branchStates[key]);
        assert.equal(replaced.branchBases.first, checkpoint);
        assert.equal(historyReads, 0);
        const opening = { ...messages[0], swipes: ['first', 'second'], swipeIds: ['left', 'right'], activeSwipeIndex: 1,
            nativePluginOpeningRoutes: { left: { existing: true } }, extra: { swipeHostMetadata: { 0: { prior: true } } } };
        const route = { plugin: { version: 1 } }, metadata = { newOpening: true };
        api.workspaceStore.setState({ messages: [opening], activeLeafId: opening.id, chatMetadata: metadata, nativePluginRoute: route });
        api.sealBranchPoint();
        const savedOpening = api.workspaceStore.getState().messages[0];
        assert.equal(savedOpening.branchStates, undefined);
        assert.equal(savedOpening.nativePluginOpeningRoutes.right, route);
        assert.equal(savedOpening.nativePluginOpeningRoutes.left, opening.nativePluginOpeningRoutes.left);
        assert.equal(savedOpening.extra.swipeHostMetadata[1], metadata);
        assert.equal(savedOpening.extra.swipeHostMetadata[0], opening.extra.swipeHostMetadata[0]);
        assert.equal(opening.nativePluginOpeningRoutes.right, undefined);
        assert.equal(opening.extra.swipeHostMetadata[1], undefined);
        api.workspaceStore.setState({ activeLeafId: tail.id, chatMetadata: beforeLibrary.chatMetadata, nativePluginRoute: beforeLibrary.nativePluginRoute });
        const metadataWithMemory = { baibai_book: { version: 3, summaries: [{ id: 'kept', childIds: ['leaf0'] }, { id: 'other route', childIds: ['missing'] }] } };
        api.workspaceStore.setState({ messages, storyWorldbooks: [book], chatMetadata: metadataWithMemory });
        let previous = api.snapshot(), version, firstVersion, entries, retransmitted = 0;
        const bytes = value => Buffer.byteLength(JSON.stringify(value));
        const oldSize = value => bytes([{ ...value, rawData: undefined }]);
        const initialBytes = bytes(previous.worldbooks);
        assert.deepEqual(previous.chatMetadata.baibai_book.summaries.map(item => item.id), ['kept']);
        assert.ok(initialBytes < oldSize(book));
        let replacedBytes = 0, writeSnapshotsMs = 0;
        const projection = { floorsMs: 0, checked: 0, refreshed: 0 };
        const start = performance.now();
        for (let index = 0; index < 86; index++) {
            const read = await api.requestWorldbook('worldbook.read', { name: book.name, version });
            if (read.entries) {
                entries = structuredClone(read.entries);
                assert.deepEqual(entries.map(entry => entry.content), book.entries.map(entry => entry.content));
            }
            firstVersion ??= read.version;
            const draft = api.copyHelperEntries(entries);
            const target = draft.findIndex(entry => !/\[RENDER:|@@render_(?:before|after)/.test(entry.name + entry.content));
            if (index < 4) draft[target].enabled = !draft[target].enabled;
            const changes = draft.flatMap((entry, offset) => entry.enabled === entries[offset].enabled ? [] : [{ index: offset, uid: entry.uid, fields: { enabled: entry.enabled }, removed: [] }]);
            const result = await api.requestWorldbook('worldbook.update', { name: book.name, changes, version: read.version });
            if (result.changes.length) { entries = [...entries]; for (const change of result.changes) entries[change.index] = structuredClone(change.entry); }
            assert.equal(api.copyHelperEntries(entries)[target].enabled, draft[target].enabled);
            version = result.version;
            const snapshotStart = performance.now(), next = api.snapshot(projection);
            if (result.changes.length) writeSnapshotsMs += performance.now() - snapshotStart;
            if (result.changes.length) replacedBytes += oldSize(api.workspaceStore.getState().storyWorldbooks[0]);
            retransmitted += next.messages.filter((node, floor) => node !== previous.messages[floor]).length;
            assert.equal(next.worldbooks, previous.worldbooks);
            assert.equal(next.chatMetadata, previous.chatMetadata);
            previous = next;
        }
        context.diagnostic(`100 floors, ${entries.length} entries, 172 host calls: ${Math.round(performance.now() - start)} ms, ${retransmitted} floor retransmissions`);
        context.diagnostic(`Worldbooks field, UTF-8 JSON equivalent: initial ${oldSize(book)} -> ${initialBytes} bytes; four chapter flips ${replacedBytes} -> 0 bytes`);
        assert.equal(retransmitted, 0);
        context.diagnostic(`Four chapter updates: ${writeSnapshotsMs.toFixed(1)} ms preparing return snapshots for 100 floors; ${projection.refreshed}/${projection.checked} floor projections refreshed`);
        const filteredMetadata = previous.chatMetadata;
        api.workspaceStore.setState({ chatMetadata: { ...metadataWithMemory, tipsy_host_route_messages: { '["floor0","floor0:0"]': { extra: {} } } } });
        assert.deepEqual(api.snapshot().chatMetadata.baibai_book.summaries, []);
        api.workspaceStore.setState({ chatMetadata: metadataWithMemory, messages: messages.map((node, index) => index ? node : { ...node, extra: { ...node.extra, helperSwipeInfo: { 0: { bbs_omit: true } } } }) });
        assert.deepEqual(api.snapshot().chatMetadata.baibai_book.summaries, []);
        assert.equal(filteredMetadata.baibai_book.summaries.length, 1);
        api.workspaceStore.setState({ messages });
        assert.deepEqual(api.snapshot().chatMetadata.baibai_book.summaries, filteredMetadata.baibai_book.summaries);
        await assert.rejects(api.requestWorldbook('worldbook.update', { name: book.name, version: firstVersion, changes: [] }), /重新读取/);
        const updatedBook = api.workspaceStore.getState().storyWorldbooks[0];
        const init = { ...updatedBook.entries[0], comment: '[InitVar] chapter', content: 'chapter: 2', disabled: true };
        api.workspaceStore.setState({ storyWorldbooks: [{ ...updatedBook, entries: [init] }] });
        assert.deepEqual(api.snapshot().worldbooks, [{ name: book.name, entries: [{ comment: init.comment, content: init.content }] }]);
        api.workspaceStore.setState({ storyWorldbooks: [{ ...updatedBook, entries: [{ ...init, content: 'chapter: 3' }] }] });
        assert.equal(api.snapshot().worldbooks[0].entries[0].content, 'chapter: 3');
        const later = { ...init, comment: '[initvar] another', content: 'chapter: 4' };
        for (const order of [[later, init], [init, later], [{ ...init, comment: 'ordinary' }]]) {
            api.workspaceStore.setState({ storyWorldbooks: [{ ...updatedBook, entries: order }] });
            assert.deepEqual(api.snapshot().worldbooks[0].entries, order.filter(entry => /\[initvar\]/i.test(entry.comment)).map(({ content, comment }) => ({ content, comment })));
        }
        api.workspaceStore.setState({ storyWorldbooks: [{ ...updatedBook, entries: [{ ...updatedBook.entries[0], content: '@@always_enabled\n@@render_before\n<body>test</body>' }] }] });
        const withTemplate = api.snapshot();
        assert.ok(withTemplate.messages.every(node => node.templatePending));
        api.scopedVariableStore.setState({ extension: { EjsTemplate: { depth_limit: 0 } } });
        const withLimit = api.snapshot();
        assert.equal(withLimit.messages[0].templatePending, false);
        assert.equal(withLimit.messages.at(-1).templatePending, true);
        api.workspaceStore.setState({ storyWorldbooks: [book] });
        assert.notEqual(api.snapshot().messages.at(-1), withLimit.messages.at(-1));
        const staticRule = { id: 'static', scriptName: 'static', placement: ['render'], findRegex: 'ordinary text', replaceString: 'formatted' };
        const dynamicRule = { ...staticRule, id: 'dynamic', findRegex: 'floor 99:', replaceString: '{{random::one::two}}' };
        api.scopedVariableStore.setState({ extension: { EjsTemplate: { enabled: false }, tipsy_regex: { rules: [staticRule, dynamicRule] } } });
        api.workspaceStore.setState({ storyCharacter: undefined, characters: [], messages: messages.map(node => ({ ...node, content: `floor ${node.floor}: ordinary text` })) });
        const random = context.mock.method(Math, 'random', () => 0);
        const withRules = api.snapshot();
        assert.equal(withRules.messages[0].formatted, 'floor 0: formatted');
        assert.equal(withRules.messages[99].formatted, 'one formatted');
        random.mock.mockImplementation(() => 0.99);
        api.workspaceStore.setState({ storyWorldbooks: [changedBook] });
        const sample = { checked: 0, refreshed: 0, floorsMs: 0 }, afterToggle = api.snapshot(sample);
        assert.equal(sample.checked, 100);
        assert.equal(sample.refreshed, 1);
        assert.equal(afterToggle.messages[0], withRules.messages[0]);
        assert.equal(afterToggle.messages[99].formatted, 'two formatted');
    } finally {
        if (original) Object.defineProperty(globalThis, 'localStorage', original); else delete globalThis.localStorage;
        await rm(outfile, { force: true });
    }
});

test('long chat template checks follow history, settings, route text and worldbook changes', async context => {
    const directory = resolve('node_modules/.cache');
    await mkdir(directory, { recursive: true });
    const outfile = resolve(directory, `long-chat-${randomUUID()}.mjs`);
    try {
        await build({ stdin: { contents: `
            export * from './src/store/workspace/prompt';
            export * from './src/store/workspace/message-display';
            export { requiresMessageTemplates } from './src/store/workspace/render-requirements';
            export * from './src/store/workspace/state';
            export * from './src/store/scoped-variable-store';
            export * from './src/store/route-message-data';`, resolveDir: process.cwd() }, outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external',
            plugins: [{ name: 'raw', setup(plugin) {
                plugin.onResolve({ filter: /\?raw$/ }, args => ({ path: args.path, namespace: 'raw' }));
                plugin.onLoad({ filter: /.*/, namespace: 'raw' }, () => ({ contents: 'export default ""' }));
            } }] });
        const api = await import(pathToFileURL(outfile).href);
        const messages = Array.from({ length: 800 }, (_, floor) => {
            const content = `floor ${floor}: ${'plain text '.repeat(150)}`;
            return { id: `node-${floor}`, floor, parentId: floor ? `node-${floor - 1}` : null, role: floor % 2 ? 'user' : 'assistant', content, swipes: [content], activeSwipeIndex: 0 };
        });
        api.workspaceStore.setState({ messages, activeChatId: 'test', activeLeafId: messages.at(-1).id });
        api.scopedVariableStore.setState({ message: Object.fromEntries(messages.map(node => [node.id, { values: Array.from({ length: 200 }, (_, index) => index) }])) });
        const detachedInput = api.createPromptAssemblyInput();
        detachedInput.initialMessageVariables[messages[0].id].values[0] = -1;
        assert.equal(api.readScopedVariables('message', { messageId: messages[0].id }).values[0], 0);
        let preloads = 0;
        api.connectTemplateCommit(async () => { preloads++; });
        await api.ensureTemplatePreload();
        const samples = async run => {
            const times = [];
            for (let index = 0; index < 5; index++) {
                const start = performance.now(); await run(); times.push(performance.now() - start);
            }
            return times.sort((left, right) => left - right)[2].toFixed(1);
        };
        const display = await samples(() => {
            for (const node of messages) assert.equal(api.isMessageTemplatePending(node), false);
        });
        const prepare = await samples(async () => { await api.ensureTemplatePreload(); await api.refreshMessageTemplates(true); });
        context.diagnostic(`800 floors, median of 5: display template checks ${display} ms; warm preload + no-template refresh ${prepare} ms`);
        assert.equal(preloads, 1);
        api.workspaceStore.setState({ userName: 'changed' });
        await api.ensureTemplatePreload();
        assert.equal(preloads, 2);
        const tail = messages.at(-1);
        api.workspaceStore.setState({ messages: [...messages.slice(0, -1), { ...tail, content: '<%= 1 %>' }] });
        assert.equal(api.isMessageTemplatePending(messages[0]), true);
        api.scopedVariableStore.setState({ extension: { EjsTemplate: { depth_limit: 0 } } });
        assert.equal(api.isMessageTemplatePending(messages[0]), false);
        assert.equal(api.isMessageTemplatePending(tail), true);
        api.workspaceStore.setState({ messages });
        assert.equal(api.isMessageTemplatePending(tail), false);
        api.workspaceStore.setState({ lorebooks: [{ id: 'book', name: 'book', entries: [{ comment: '[RENDER:BEFORE]', content: 'hello', disabled: true }] }], activeLorebookIds: ['book'] });
        assert.equal(api.isMessageTemplatePending(tail), true);
        api.workspaceStore.setState({ activeLorebookIds: [], chatMetadata: { [api.routeMessageDataKey]: { [api.routeMessageKey(tail)]: { content: { base: tail.content, value: '<%= 2 %>' } } } } });
        assert.equal(api.isMessageTemplatePending(tail), false);
        assert.equal(api.createPromptAssemblyInput().messages.at(-1).content, '<%= 2 %>');
        assert.equal(api.requiresMessageTemplates(true), true);
        api.workspaceStore.setState({ activeLeafId: messages[10].id });
        assert.equal(api.requiresMessageTemplates(true), false);
        api.workspaceStore.setState({ activeLeafId: tail.id, chatMetadata: undefined, messages: [...messages.slice(0, -1), { ...tail, extra: { tipsy_template_source: { 0: 'original' } } }] });
        assert.equal(api.requiresMessageTemplates(true), true);
        assert.equal(api.isMessageTemplatePending(tail), false);
        api.scopedVariableStore.setState({ extension: { EjsTemplate: { enabled: false } } });
        assert.equal(api.requiresMessageTemplates(true), false);
    } finally { await rm(outfile, { force: true }); }
});

test('offline storage reads one consistent envelope per load, including nested records', async context => {
    const directory = resolve('node_modules/.cache');
    await mkdir(directory, { recursive: true });
    const outfile = resolve(directory, `offline-read-${randomUUID()}.mjs`);
    const envelope = 'tipsy_isle:v1:snapshot_bundle';
    const storage = new Map();
    let reads = 0;
    context.mock.method(globalThis, 'fetch', async () => ({ ok: false }));
    const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem(key) {
        if (key === envelope) reads++;
        return storage.get(key) ?? null;
    } } });
    try {
        await build({ entryPoints: ['src/core/platform-bridge.ts'], outfile, bundle: true, format: 'esm', platform: 'node', packages: 'external' });
        const { platformStorage } = await import(pathToFileURL(outfile).href);
        const snapshots = { story: { $format: 'tipsy-snapshot-v2', value: Array.from({ length: 45 }, (_, floor) => ({ $tipsyRecord: `floor:${floor}` })) } };
        for (let floor = 0; floor < 45; floor++) snapshots[`floor:${floor}`] = { floor, shared: { $tipsyRecord: 'shared' } };
        snapshots.shared = { value: 1 };
        storage.set(envelope, JSON.stringify({ snapshots }));
        const first = await platformStorage.loadSnapshot('story', null);
        assert.equal(reads, 1);
        assert.equal(first.length, 45);
        assert.equal(first[0].shared, first.at(-1).shared);
        snapshots.shared.value = 2;
        storage.set(envelope, JSON.stringify({ snapshots }));
        assert.equal((await platformStorage.loadSnapshot('story', null))[0].shared.value, 2);
        assert.equal(first[0].shared.value, 1);
        delete snapshots.shared;
        storage.set(envelope, JSON.stringify({ snapshots }));
        await assert.rejects(platformStorage.loadSnapshot('story', null), /不完整/);
        storage.delete(envelope);
        storage.set('tipsy_isle:v1:story', JSON.stringify({ legacy: true }));
        assert.deepEqual(await platformStorage.loadSnapshot('story', null), { legacy: true });
    } finally {
        if (original) Object.defineProperty(globalThis, 'localStorage', original); else delete globalThis.localStorage;
        await rm(outfile, { force: true });
    }
});
