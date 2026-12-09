import { definePlugin, type Panel } from '@tipsy-isle/plugin-sdk';

export default definePlugin({
    commands: {
        async query(api, input) {
            const database = 'sandbox';
            const title = 'TriviumDB 查询台';
            if (!(await api.host.capabilities()).features.includes('tdb.tql')) {
                return { title, blocks: [{ type: 'text', text: '此宿主未启用嵌入式 TriviumDB。' }] };
            }
            const query = String(input.action?.values.query ?? 'MATCH (n) RETURN n LIMIT 10');
            const panel: Panel = {
                title,
                fields: [{ id: 'query', label: 'TQL', type: 'textarea', initial: query, required: true }],
                actions: [{ id: 'read', label: '执行查询', kind: 'primary' }, { id: 'write', label: '执行写入' }],
            };
            try {
                if (input.action?.id === 'write') {
                    const result = await api.tdb.mutate({ database, query });
                    panel.blocks = [{ type: 'text', text: `影响 ${result.affected} 行。` }];
                } else if (input.action?.id === 'read') {
                    const result = await api.tdb.query({ database, query });
                    const preview = JSON.stringify(result.rows, null, 2);
                    panel.blocks = [{ type: 'text', text: `返回 ${result.rowCount} 行。\n${preview.slice(0, 1800)}${preview.length > 1800 ? '…' : ''}` }];
                }
            } catch (error) {
                panel.blocks = [{ type: 'text', text: error instanceof Error ? error.message.slice(0, 1800) : '数据库调用失败' }];
            }
            return panel;
        },
    },
});
