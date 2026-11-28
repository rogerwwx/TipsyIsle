import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/core/story-save-format.ts'], bundle: true,
    write: false, format: 'esm', platform: 'node' });
const { decodeStoryFile, encodeStoryFile } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const bundleId = '1234567890abcdef1234567890abcdef';
const header = {
    user_name: '小测',
    character_name: '柏宝书角色',
    chat_metadata: {
        variables: { stat_data: { hp: 10 } },
        baibai_book: {
            version: 3,
            summaries: [{ id: 'sum_1', text: '压缩摘要', level: 1, createdAt: 1700000000000, auto: true, childIds: ['leaf_a'] }],
            varsTemplate: { json: {}, meaning: '', rule: '' },
        },
        bbs_bundles: [bundleId],
        note_prompt: '作者备注',
        integrity: 'checksum-xyz',
        quickReply: { setList: [{ name: '快速回复' }] },
    },
};
const swipeLeaf = { id: 'leaf_a', text: '第一版摘要', delta: { items: { add: [{ name: '钥匙' }] } } };
const activeLeaf = { id: 'leaf_a', text: '第二版摘要', delta: { time: '白天' } };
const assistantRow = {
    name: '角色',
    is_user: false,
    mes: '第二版正文',
    swipe_id: 1,
    swipes: ['第一版', '第二版'],
    send_date: '2024-01-01T00:00:00.000Z',
    swipe_info: [
        { send_date: '2024-01-01T00:00:00.000Z', extra: { bbs_leaf: swipeLeaf, reasoning: '第一版思考' } },
        { send_date: '2024-01-02T00:00:00.000Z', extra: { reasoning: '第二版思考' } },
    ],
    extra: {
        bbs_leaf: activeLeaf,
        bbs_hidden: true,
        bbs_omit: false,
        bbs_internal_notice: '内部提示',
        title: '标题',
        reasoning: '当前思考',
    },
    variables: [{ a: 1 }, { a: 2 }],
};
const userRow = {
    name: '小测',
    is_user: true,
    mes: '用户输入',
    send_date: '2024-01-03T00:00:00.000Z',
    extra: { bias: '前缀', third_party_flag: { keep: true } },
};
const toFile = lines => new File(lines.map(line => `${JSON.stringify(line)}\n`), 'chat.jsonl');
const swipeExtra = (node, index) => typeof node.swipes[index] === 'object' ? node.swipes[index].extra : {};
const importTavern = async lines => {
    const story = await decodeStoryFile(toFile(lines));
    assert.equal(story.kind, 'tavern');
    return story;
};

test('保留消息与逐回复记忆，以及聊天级柏宝书元数据', async () => {
    const story = await importTavern([header, assistantRow, userRow]);
    const [assistant, user] = story.messages;

    assert.deepEqual(assistant.extra.bbs_leaf, activeLeaf);
    assert.equal(assistant.extra.bbs_hidden, true);
    assert.equal(assistant.extra.bbs_omit, false);
    assert.equal(assistant.extra.bbs_internal_notice, '内部提示');
    assert.equal(assistant.extra.title, '标题');
    assert.equal(assistant.content, '第二版正文');
    assert.deepEqual(swipeExtra(assistant, 0).bbs_leaf, swipeLeaf);
    assert.equal(swipeExtra(assistant, 0).reasoning, '第一版思考');
    assert.deepEqual(swipeExtra(assistant, 1).bbs_leaf, activeLeaf);
    assert.equal(swipeExtra(assistant, 1).reasoning, '第二版思考');
    assert.equal(swipeExtra(assistant, 0).bbs_hidden, true);
    assert.equal(user.extra.bias, '前缀');
    assert.deepEqual(user.extra.third_party_flag, { keep: true });

    assert.deepEqual(story.chatMetadata.baibai_book, header.chat_metadata.baibai_book);
    assert.deepEqual(story.chatMetadata.bbs_bundles, [bundleId]);
    assert.equal(story.chatMetadata.note_prompt, '作者备注');
    for (const key of ['integrity', 'variables', 'quickReply']) assert.equal(Object.hasOwn(story.chatMetadata, key), false);
    assert.deepEqual(story.quickReply.setList, [{ name: '快速回复' }]);
    assert.deepEqual(story.variables, { stat_data: { hp: 10 } });
    assert.deepEqual(assistant.extra.variables, { a: 2 });
    assert.deepEqual(assistant.extra.swipeVariables, { 0: { a: 1 }, 1: { a: 2 } });
});

test('没有扩展数据时聊天元数据为空，并过滤空回复变量', async () => {
    const plain = { name: '角色', is_user: false, mes: '正文', send_date: '2024-01-01T00:00:00.000Z' };
    const story = await importTavern([{ user_name: '小测', character_name: '角色', chat_metadata: { variables: {} } }, plain]);
    assert.equal(story.chatMetadata, undefined);
    assert.deepEqual(story.messages[0].extra.swipeVariables, {});
});

test('选中回复使用消息的实时记忆，其他回复保留各自快照', async () => {
    const row = structuredClone(assistantRow);
    row.swipe_info[0].extra.bbs_hidden = false;
    row.swipe_info[1].extra.bbs_leaf = { id: '旧叶子', text: '过期摘要' };
    row.swipe_info[1].extra.bbs_hidden = false;
    row.swipe_info[1].extra.snapshot_only = { keep: true };
    const { messages: [node] } = await importTavern([header, row]);
    assert.deepEqual(swipeExtra(node, 0).bbs_leaf, swipeLeaf);
    assert.equal(swipeExtra(node, 0).bbs_hidden, false);
    assert.deepEqual(swipeExtra(node, 1).bbs_leaf, activeLeaf);
    assert.equal(swipeExtra(node, 1).bbs_hidden, true);
    assert.deepEqual(swipeExtra(node, 1).snapshot_only, { keep: true });
});

test('思考内容不跨回复传播，选中回复没有快照时使用当前思考', async () => {
    const row = {
        ...structuredClone(assistantRow), swipes: ['第一版', '第二版', '第三版'],
        swipe_info: [{ extra: { reasoning: '第一版思考' } }, {}, {}],
    };
    const { messages: [node] } = await importTavern([header, row]);
    assert.equal(node.swipes[0].reasoning, '第一版思考');
    assert.equal(node.swipes[1].reasoning, '当前思考');
    assert.equal(node.reasoning, '当前思考');
    assert.equal(node.swipes[2].reasoning, undefined);
    assert.equal(swipeExtra(node, 0).reasoning, '第一版思考');
    assert.equal(swipeExtra(node, 2).reasoning, undefined);
});

test('过滤外来不安全键与宿主键，回复变量进入独立变量表', async () => {
    const unsafe = Object.fromEntries(['__proto__', 'constructor', 'prototype'].map(key => [key, { imported: true }]));
    const hostile = {
        ...unsafe, swipeVariables: { 0: { injected: true } }, chatVariables: { injected: true },
        helperSwipeInfo: { injected: true }, tipsy_template_render: { injected: true },
    };
    const row = {
        name: '角色', is_user: false, mes: '第二版正文', swipe_id: 1, swipes: ['第一版', '第二版'],
        extra: { ...hostile, bbs_leaf: activeLeaf },
        swipe_info: [
            { extra: { ...hostile, bbs_leaf: swipeLeaf, variables: { a: 1 } } },
            { extra: { ...hostile, variables: { a: 2 } } },
        ],
    };
    const metadata = {
        ...header.chat_metadata, ...hostile, tipsy_foreign_state: { injected: true },
    };
    const story = await importTavern([{ ...header, chat_metadata: metadata }, row]);
    const node = story.messages[0];
    for (const extra of [node.extra, swipeExtra(node, 0), swipeExtra(node, 1), story.chatMetadata]) {
        for (const key of ['__proto__', 'constructor', 'prototype', 'helperSwipeInfo', 'tipsy_template_render']) {
            assert.equal(Object.hasOwn(extra, key), false, key);
        }
    }
    for (const extra of [swipeExtra(node, 0), swipeExtra(node, 1), story.chatMetadata]) {
        for (const key of ['variables', 'swipeVariables', 'chatVariables']) assert.equal(Object.hasOwn(extra, key), false, key);
    }
    assert.equal(Object.hasOwn(story.chatMetadata, 'tipsy_foreign_state'), false);
    assert.deepEqual(node.extra.swipeVariables, { 0: { a: 1 }, 1: { a: 2 } });
    assert.deepEqual(node.extra.variables, { a: 2 });
    assert.deepEqual(node.extra.chatVariables, { stat_data: { hp: 10 } });
});

test('共享消息记忆在各回复中是独立副本，修改一个回复不污染其他回复', async () => {
    const row = {
        name: '角色', is_user: false, mes: '第一版', swipe_id: 0, swipes: ['第一版', '第二版'],
        extra: { bbs_leaf: activeLeaf },
    };
    const { messages: [node] } = await importTavern([header, row]);
    assert.notStrictEqual(swipeExtra(node, 0).bbs_leaf, node.extra.bbs_leaf);
    assert.notStrictEqual(swipeExtra(node, 0).bbs_leaf, swipeExtra(node, 1).bbs_leaf);
    swipeExtra(node, 0).bbs_leaf.delta.time = '夜晚';
    assert.deepEqual(node.extra.bbs_leaf, activeLeaf);
    assert.deepEqual(swipeExtra(node, 1).bbs_leaf, activeLeaf);
});

test('酒馆记忆与元数据经 tipsy-story 编解码往返仍完整保留', async () => {
    const imported = await importTavern([header, assistantRow, userRow]);
    const character = { id: 'card', name: '柏宝书角色', regexScripts: [], alternateGreetings: [] };
    const chat = {
        id: 'chat', characterId: character.id, messages: imported.messages,
        activeLeafId: imported.messages.at(-1).id, timedStates: {},
        continuation: {
            variables: { global: {}, chat: { chat: imported.variables }, message: {} },
            chatMetadata: imported.chatMetadata, activeLorebookIds: [],
            extensions: { quickReplyV2: { chatConfigs: { chat: imported.quickReply } } },
        },
    };
    const bytes = await encodeStoryFile(chat, character);
    assert.deepEqual([...bytes.slice(0, 2)], [0x50, 0x4b]);
    const restored = await decodeStoryFile(new File([bytes], '回归.tipsy-story'));
    assert.equal(restored.kind, 'tipsy');
    // 存档清理使用无原型对象，比较实际序列化数据而非对象原型。
    const plain = value => JSON.parse(JSON.stringify(value));
    assert.deepEqual(plain(restored.chat.messages), plain(imported.messages));
    assert.deepEqual(plain(restored.chat.continuation.chatMetadata), imported.chatMetadata);
    assert.deepEqual(plain(restored.chat.continuation.variables.chat.chat), imported.variables);
    assert.deepEqual(plain(restored.chat.continuation.extensions.quickReplyV2.chatConfigs.chat), imported.quickReply);
});
