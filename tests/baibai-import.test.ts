import { describe, it, expect } from 'vitest';
import { decodeStoryFile } from '../src/core/story-save-format';
import type { ChatSwipeItem } from '../src/types';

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

const toFile = (lines: unknown[]) => new File(lines.map(line => `${JSON.stringify(line)}\n`), 'chat.jsonl');

const swipeExtra = (node: { swipes: Array<string | ChatSwipeItem> }, index: number) =>
    (typeof node.swipes[index] === 'object' ? (node.swipes[index] as ChatSwipeItem).extra : {}) as Record<string, unknown>;

describe('SillyTavern JSONL 导入的柏宝书与扩展数据', () => {
    it('保留逐楼 bbs_* 字段、per-swipe 摘要与聊天级 baibai_book', async () => {
        const story = await decodeStoryFile(toFile([header, assistantRow, userRow]));
        if (story.kind !== 'tavern') throw new Error('应当识别为酒馆存档');
        const [assistant, user] = story.messages;

        // 逐楼记忆字段完整保留
        expect(assistant.extra?.bbs_leaf).toEqual(activeLeaf);
        expect(assistant.extra?.bbs_hidden).toBe(true);
        expect(assistant.extra?.bbs_omit).toBe(false);
        expect(assistant.extra?.bbs_internal_notice).toBe('内部提示');
        expect(assistant.extra?.title).toBe('标题');

        // 不同 Swipe 的独立数据:非选中 swipe 保留自己的快照,选中 swipe 用当前叶子
        expect(swipeExtra(assistant, 0).bbs_leaf).toEqual(swipeLeaf);
        expect(swipeExtra(assistant, 0).reasoning).toBe('第一版思考');
        expect(swipeExtra(assistant, 1).bbs_leaf).toEqual(activeLeaf);
        expect(swipeExtra(assistant, 1).reasoning).toBe('第二版思考');
        expect(swipeExtra(assistant, 0).bbs_hidden).toBe(true);

        // 其他扩展的消息级 extra 不丢
        expect(user.extra?.bias).toBe('前缀');
        expect(user.extra?.third_party_flag).toEqual({ keep: true });

        // 聊天级 metadata:森林与相关元数据完整迁移,宿主无关键不入库
        expect(story.chatMetadata?.baibai_book).toEqual(header.chat_metadata.baibai_book);
        expect(story.chatMetadata?.bbs_bundles).toEqual([bundleId]);
        expect(story.chatMetadata?.note_prompt).toBe('作者备注');
        expect(story.chatMetadata?.integrity).toBeUndefined();
        expect(story.chatMetadata?.variables).toBeUndefined();
        expect(story.chatMetadata?.quickReply).toBeUndefined();
        expect(story.quickReply?.setList).toEqual([{ name: '快速回复' }]);

        // 原有变量行为不受影响
        expect(story.variables).toEqual({ stat_data: { hp: 10 } });
        expect(assistant.extra?.variables).toEqual({ a: 2 });
        expect(assistant.extra?.swipeVariables).toEqual({ 0: { a: 1 }, 1: { a: 2 } });
    });

    it('没有扩展数据时 chatMetadata 为空且不抛错', async () => {
        const plain = { name: '角色', is_user: false, mes: '正文', send_date: '2024-01-01T00:00:00.000Z' };
        const story = await decodeStoryFile(toFile([{ user_name: '小测', character_name: '角色', chat_metadata: { variables: {} } }, plain]));
        if (story.kind !== 'tavern') throw new Error('应当识别为酒馆存档');
        expect(story.chatMetadata).toBeUndefined();
        expect(story.messages[0].extra?.swipeVariables ?? {}).toEqual({});
    });
});
