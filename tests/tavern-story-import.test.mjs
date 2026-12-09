import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

async function loadImport(t) {
    const cache = path.resolve('node_modules/.cache');
    await mkdir(cache, { recursive: true });
    const file = path.join(cache, `tavern-story-import-${crypto.randomUUID()}.mjs`);
    t.after(() => rm(file, { force: true }));
    const result = await build({
        stdin: { resolveDir: process.cwd(), contents: `
            export { decodeStoryFile, encodeStoryFile } from './src/core/story-save-format';
            export { restoreStoryResources, storySaveExcerpt } from './src/core/story-save';
            export { setStoryRuntimeLoading } from './src/core/sync/activity';
            export { hostMessageHidden, messageExtra } from './src/compatibility/chat-message-codec';
            export { baibaiLeaf, pruneBaibaiSummaries } from './src/compatibility/baibai-route';
            export { loadChatArchive } from './src/store/chat-archives';
            export { normalizeCharacterCard } from './src/pipeline/normalizer';
            export { platformStorage } from './src/core/platform-bridge';
            export { withSwipe } from './src/store/chat-tree';
            export { importAssetFile, importStoryCharacter, importStorySave, readNativeChat, restoreArchivedChat, startNewChat, workspaceStore } from './src/store/workspace-store';
        ` },
        bundle: true, write: false, format: 'esm', platform: 'node', packages: 'external',
        plugins: [{ name: 'stub-raw-imports', setup(builder) {
            builder.onResolve({ filter: /\?raw$/ }, args => ({ path: args.path, namespace: 'stub-raw' }));
            builder.onLoad({ filter: /.*/, namespace: 'stub-raw' }, () => ({ contents: 'export default "";' }));
        } }],
    });
    await writeFile(file, result.outputFiles[0].contents);
    return import(pathToFileURL(file).href);
}

const tavernFile = (...rows) => new File([rows.map(row => JSON.stringify(row)).join('\r\n')], 'story.jsonl');

test('same-name character import replaces the existing card and saved branch snapshots without recreating the story', async t => {
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { hidden: false }) });
    t.after(() => {
        if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
        if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else delete globalThis.document;
    });
    const api = await loadImport(t);
    const storage = new Map();
    t.mock.method(api.platformStorage, 'loadSnapshot', async (key, fallback) => storage.has(key) ? structuredClone(storage.get(key)) : fallback);
    let failSave = false;
    t.mock.method(api.platformStorage, 'saveSnapshots', async writes => {
        if (failSave) throw new Error('disk full');
        for (const [key,value] of Object.entries(writes)) storage.set(key, structuredClone(value));
    });
    const oldWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class {
        async postMessage({file,png}) {
            const card = api.normalizeCharacterCard(JSON.parse(await file.text()));
            if (png) card.avatar = 'data:image/png;base64,new';
            this.onmessage({data:{card}});
        }
        terminate() {}
    } });
    t.after(() => oldWorker ? Object.defineProperty(globalThis, 'Worker', oldWorker) : delete globalThis.Worker);
    api.setStoryRuntimeLoading(false);
    const old = api.normalizeCharacterCard({id:'old-card',name:'Harbor',avatar:'old.png',description:'Old version',character_book:{name:'Harbor book',entries:[]}});
    const other = api.normalizeCharacterCard({id:'other',name:'Other'});
    const bookId = old.embeddedLorebook.id;
    const binding = {primary:'Harbor book',additional:[]};
    const continuation = {portable:true,character:old,characterBinding:binding,worldbooks:[old.embeddedLorebook],activeLorebookIds:[bookId],variables:{global:{},chat:{story:{keys:1}},message:{leaf:{count:2}}},extensions:{},userName:'Player',activePersonaId:null,activePresetId:''};
    const leaf = {id:'leaf',content:'Keep this floor',swipes:['Keep this floor','Other take'],activeSwipeIndex:1,
        branchStates:{swipe:{continuation}},branchBases:{swipe:{continuation}},nativePluginReplies:{swipe:{plugin:{marker:true}}}};
    const archive = {id:'archive',characterId:old.id,messages:[leaf],continuation,activeLeafId:leaf.id,timedStates:{}};
    storage.set('chat_archive_index',[{id:'archive',characterId:old.id,characterName:old.name},{id:'other-chat',characterId:other.id}]);
    storage.set('chat_archive:archive',archive);
    api.workspaceStore.setState({characters:[old,other],lorebooks:[old.embeddedLorebook],activeCharacterId:old.id,activeChatId:'story',storyCharacter:old,
        storyCharacterBinding:binding,storyWorldbooks:[old.embeddedLorebook],messages:[leaf],activeLeafId:leaf.id,portableStory:true});
    const cardFile = (description,name='harbor') => new File([JSON.stringify({id:'incoming',name,description,character_version:'2',character_book:{name:'Harbor book',entries:[{uid:1,content:'new lore'}]}})],'card.json');
    failSave = true;
    await assert.rejects(api.importAssetFile(cardFile('Failed upgrade')), /disk full/);
    assert.equal(api.workspaceStore.getState().characters[0].description,'Old version');
    assert.equal(storage.get('chat_archive:archive').continuation.character.description,'Old version');
    failSave = false;
    assert.match(await api.importAssetFile(cardFile('New version')), /已更新同名角色卡/);
    const updated = api.workspaceStore.getState();
    assert.deepEqual(updated.characters.map(card=>card.id),['old-card','other']);
    assert.equal(updated.storyCharacter.characterVersion,'2');
    assert.equal(updated.storyCharacter.avatar,'old.png');
    assert.equal(updated.messages[0].id,leaf.id);
    assert.equal(updated.messages[0].activeSwipeIndex,1);
    assert.deepEqual(updated.messages[0].nativePluginReplies,leaf.nativePluginReplies);
    assert.deepEqual(updated.messages[0].branchBases.swipe.continuation.variables,continuation.variables);
    assert.equal(updated.messages[0].branchStates.swipe.continuation.character.description,'New version');
    assert.equal(updated.storyWorldbooks[0].id,bookId);
    assert.equal(updated.storyWorldbooks[0].entries[0].content,'new lore');
    assert.equal((await api.loadChatArchive('archive')).continuation.character.description,'New version');
    assert.equal((await api.loadChatArchive('archive')).messages[0].branchBases.swipe.continuation.character.description,'New version');
    const png = new File([await cardFile('PNG upgrade').text()],'card.png',{type:'image/png'});
    assert.equal(await api.importStoryCharacter(png),'old-card');
    assert.equal(api.workspaceStore.getState().storyCharacter.avatar,'data:image/png;base64,new');
    assert.equal((await api.loadChatArchive('archive')).continuation.character.description,'PNG upgrade');
    await new Promise(resolve=>setTimeout(resolve,60));
});

test('SillyTavern story import restores BaiBaiBook memory without making hidden floors permanent', async t => {
    const storage = new Map();
    const mockGlobal = (key, value) => {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key);
        Object.defineProperty(globalThis, key, { configurable: true, value });
        t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
    };
    mockGlobal('localStorage', { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
    mockGlobal('window', new EventTarget());
    mockGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
    const api = await loadImport(t);
    const card = { id: 'card', name: 'Harbor', firstMessage: 'Welcome', alternateGreetings: [], regexScripts: [], extensions: {} };
    api.setStoryRuntimeLoading(false);
    api.workspaceStore.setState({ characters: [card] });

    const leaf = { id: 'leaf-active', swipe: 1, text: 'Found a brass key', delta: { location: 'harbor' } };
    const alternate = { id: 'leaf-alternate', swipe: 0, text: 'Lost the key', delta: { location: 'market' } };
    const memory = { version: 3, varsTemplate: { json: { keys: 0 }, meaning: 'Key count', rule: '' }, summaries: [
        { id: 'history', text: 'Old story', imported: true, importedFloorStart: 0, importedFloorEnd: 0, childIds: [] },
        { id: 'compressed', text: 'Harbor memories', childIds: ['history', leaf.id] },
        { id: 'other-route', text: 'Market memories', childIds: [alternate.id] },
    ] };
    const data = await api.decodeStoryFile(tavernFile(
        { character_name: card.name, chat_metadata: { baibai_book: memory, bbs_bundles: ['a'.repeat(32)], variables: { keys: 1 }, quickReply: { setList: [] } } },
        { mes: 'At the gate', is_system: true },
        { mes: 'Found a key<bbs_items>Brass key</bbs_items>', is_system: true, swipe_id: 1, swipes: ['Lost it', 'A key'],
            extra: { bbs_leaf: leaf, bbs_hidden: true, unknown_plugin_data: true }, swipe_info: [{ extra: { bbs_leaf: alternate } }, { extra: { bbs_leaf: alternate } }] },
        { mes: 'Backlog', extra: { bbs_omit: true, bbs_internal_notice: 'backlog' } },
    ));
    assert.equal(data.hasOtherMetadata, true);
    const importResult = await api.importStorySave(data, card.id, false, () => {});
    const archived = await api.loadChatArchive(importResult.id);
    const metadata = archived.continuation.chatMetadata;
    assert.deepEqual(metadata.baibai_book, memory);
    assert.equal(metadata.bbs_bundles, undefined);
    assert.deepEqual(archived.continuation.variables.chat[archived.id], { keys: 1 });
    assert.deepEqual(archived.continuation.extensions.quickReplyV2.chatConfigs[archived.id], { setList: [] });

    const [system, reply, notice] = archived.messages;
    assert.equal(api.hostMessageHidden(system, metadata), true);
    assert.equal(api.hostMessageHidden(reply, metadata), true);
    assert.equal(api.hostMessageHidden(reply, {}), false);
    assert.equal(api.hostMessageHidden(api.withSwipe(reply, 0), metadata), false);
    assert.deepEqual(api.baibaiLeaf(api.messageExtra(reply, 1, metadata), 1), leaf);
    assert.deepEqual(api.baibaiLeaf(api.messageExtra(reply, 0, metadata), 0), alternate);
    assert.equal(api.messageExtra(reply, 1, metadata).unknown_plugin_data, undefined);
    assert.match(reply.content, /<bbs_items>Brass key<\/bbs_items>/);
    assert.equal(api.messageExtra(notice).bbs_omit, true);
    assert.equal(api.messageExtra(notice).bbs_internal_notice, 'backlog');
    assert.deepEqual(api.pruneBaibaiSummaries(metadata, new Set([leaf.id]), archived.messages.length).baibai_book.summaries.map(node => node.id), ['history', 'compressed']);

    await api.startNewChat();
    assert.equal(api.workspaceStore.getState().chatMetadata, undefined);
    await api.restoreArchivedChat(archived.id);
    assert.deepEqual(api.workspaceStore.getState().chatMetadata.baibai_book, memory);
    const bytes = await api.encodeStoryFile(api.readNativeChat(archived.id), card);
    const saved = await api.decodeStoryFile(new File([bytes], 'story.tipsy-story'));
    const { chat: copy } = api.restoreStoryResources(saved.chat, saved.character, { characters: [card], lorebooks: [], presets: [] });
    assert.notEqual(copy.messages[1].id, reply.id);
    assert.deepEqual(structuredClone(copy.continuation.chatMetadata.baibai_book), memory);
    assert.equal(api.hostMessageHidden(copy.messages[1], copy.continuation.chatMetadata), true);
});

test('story decoder handles plain chats and preserves older BaiBaiBook summaries for plugin migration', async t => {
    const { decodeStoryFile, messageExtra, pruneBaibaiSummaries, storySaveExcerpt } = await loadImport(t);
    const plain = await decodeStoryFile(tavernFile({ chat_metadata: { variables: { count: 2 } } }, { mes: 'Plain chat' }));
    assert.deepEqual(plain.variables, { count: 2 });
    assert.equal(plain.chatMetadata, undefined);
    assert.equal(plain.hasOtherMetadata, false);

    const memory = { version: 2, summaries: [{ id: 'old-leaf', level: 0, text: 'Old memory', delta: {}, coveredIndices: [0], childIds: [] }] };
    const data = await decodeStoryFile(tavernFile({ chat_metadata: { baibai_book: memory } }, { mes: 'Visible' },
        { mes: 'Hidden', is_system: true, swipe_info: [{ extra: { bbs_hidden: true } }] },
        { mes: 'Stale swipe data', extra: {}, swipe_info: [{ extra: { bbs_leaf: { id: 'deleted-leaf' } } }] }));
    assert.equal(data.hasOtherMetadata, false);
    assert.equal(messageExtra(data.messages[2]).bbs_leaf, undefined);
    assert.equal(storySaveExcerpt({ messages: data.messages.slice(0, 2), activeLeafId: data.messages[1].id, continuation: data }), 'Visible');
    assert.deepEqual(pruneBaibaiSummaries(data.chatMetadata, new Set(), 3).baibai_book, memory);
});
