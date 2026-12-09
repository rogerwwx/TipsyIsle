import { definePlugin, type IndexDocument, type MessageRef } from '@tipsy-isle/plugin-sdk';

const collection = 'memory';
const windowSize = 128;
const slotId = (slot: number) => `slot_${slot}`;

function source(value: unknown, chatId: string): MessageRef | undefined {
    if (!value || typeof value !== 'object' || !('chatId' in value) || value.chatId !== chatId
        || !('messageId' in value) || !('swipeId' in value) || !('revision' in value)) return;
    const { messageId, swipeId, revision } = value;
    if (typeof messageId === 'string' && typeof swipeId === 'string' && typeof revision === 'string') {
        return { messageId, swipeId, revision };
    }
}

export default definePlugin({
    async onStoryChange(api) {
        if (!(await api.host.capabilities()).features.includes('index.triviumdb-bm25')) return;
        const route = api.context.route;
        const unused = new Set(Array.from({ length: windowSize }, (_, i) => slotId(i)));
        let before: number | undefined;
        let slot = 0;
        let visited = 0;
        // 通知可能合并或来自同步，直接核对当前路线快照也能处理离线期间的编辑和删除。
        while (route && visited < windowSize) {
            const page = await api.story.readMessages({ before, limit: Math.min(16, windowSize - visited) });
            if (!page.messages.length) break;
            if (!visited) slot = page.messages[page.messages.length - 1].floor % windowSize;
            const documents: IndexDocument[] = [];
            for (const message of [...page.messages].reverse()) {
                const id = slotId(slot);
                slot = (slot + windowSize - 1) % windowSize;
                visited++;
                if (message.hidden || !message.settled || message.role === 'system') continue;
                const text = (message.summary?.trim() || message.text.trim()).slice(0, 2400);
                if (!text) continue;
                unused.delete(id);
                documents.push({ id, text, value: { chatId: route.chatId, ...message.ref } });
            }
            if (documents.length) await api.index.put({ collection, documents });
            if (page.nextBefore === null) break;
            before = page.nextBefore;
        }
        const ids = [...unused];
        for (let i = 0; i < ids.length; i += 100) await api.index.remove({ collection, ids: ids.slice(i, i + 100) });
    },

    async beforeScan(api, input) {
        const last = input.history.last;
        if (!last || input.maxTokens < 64 || !(await api.host.capabilities()).features.includes('index.triviumdb-bm25')) return;
        const current = await api.story.getMessage(last);
        if (!current || current.hidden || current.role === 'system') return;
        const query = current.text.trim().slice(-1200);
        if (!query) return;
        const hits = await api.index.search({ collection, text: query, limit: 12 });
        const lines: string[] = [];
        const seen = new Set<string>();
        // 保留提示词开销。宿主仍使用实际分词器核算最终预算。
        let remaining = Math.min(600, Math.floor((input.maxTokens - 32) / 4));
        for (const hit of hits) {
            const ref = source(hit.value, input.route.chatId);
            if (!ref || ref.messageId === last.messageId || seen.has(ref.messageId)) continue;
            // 即使新路线的索引尚在更新，也只能使用当前分支上仍可见、版本完全一致的原文。
            const message = await api.story.getMessage(ref);
            if (!message || message.hidden || !message.settled || message.role === 'system' || message.floor >= current.floor) continue;
            const text = (message.summary?.trim() || message.text.trim()).replace(/\s+/g, ' ').slice(0, Math.min(180, remaining));
            if (!text) continue;
            lines.push(text);
            seen.add(ref.messageId);
            remaining -= text.length + 1;
            if (lines.length === 3 || remaining < 16) break;
        }
        if (lines.length) return { injections: [{ text: '相关剧情回忆\n' + lines.map(line => `「${line}」`).join('\n'), role: 'user', position: 'beforePrompt', scan: false }] };
    },
});
