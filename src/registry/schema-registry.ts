import { createReactiveStore } from '../store/reactive-store';
import { platformStorage } from '../core/platform-bridge';
import { registerSnapshotSource, persistRegisteredSnapshots } from '../store/persistence';
import type { SchemaFieldDescriptor } from '../types';
import { mvuFields } from './mvu-fields';
import { vectorFields } from './vector-fields';
import { defaultConnectionLimit } from '../pipeline/context-budget';
import { DEFAULT_CONTEXT_TOKENS, DEFAULT_RESPONSE_TOKENS, DEFAULT_WORLDINFO_BUDGET_PERCENT } from '../core/generation-defaults';

export interface SchemaRegistryState {
    fields: Record<string, SchemaFieldDescriptor>;
    groupsOrder: string[];
    values: Record<string, unknown>;
}

const BUILTIN_SAMPLER_AND_UI_SCHEMAS: SchemaFieldDescriptor[] = [
    { id: 'helper.render_depth', title: '互动页面渲染深度', type: 'number', defaultValue: 0,
        group: '酒馆助手 · 渲染', mobileWeight: 'essential', validation: { min: 0, step: 1 },
        description: '从最新楼层向前计数；0 为自动（默认 5 楼）。超出深度的旧楼层不预展开变量与重型互动界面，滚出视口后自动释放内存。' },
    ...mvuFields,
    ...vectorFields,
    { id:'api.max_output_tokens', title:'连接输出上限（归档用）', type:'number', defaultValue:0, group:'模型与连接 (Connection)', mobileWeight:'advanced', validation:{min:0,step:1}, description:'填写渠道实际支持的单次最大输出。0 表示未指定；归档默认最多预留 16,384 Token，不改变剧情回复长度。' },
    { id: 'api.context_window', title: '连接实际窗口（Token）', type: 'number', defaultValue: defaultConnectionLimit, group: '模型与连接 (Connection)', mobileWeight: 'essential', validation: { min: 1, step: 1 }, description: '未填写时按 200,000 Token；实际取此值与预设上限的较小值。小窗口中转站请填写真实容量（含回复）。' },
    { id: 'memory.auto', title: '自动归档已结束的场景', type: 'boolean', defaultValue: false, group: '场景归档', mobileWeight: 'essential', description: '回复保存后，达到高水位才使用摘要连接。原始楼层不会删除。' },
    { id: 'memory.profile', title: '摘要连接', type: 'string', defaultValue: '', group: '场景归档', mobileWeight: 'essential' },
    { id: 'memory.compact_history_markup', title: '精简旧楼展示代码', type: 'boolean', defaultValue: true, group: '场景归档', mobileWeight: 'essential', description: '续写保留最近两楼的格式示例，更早楼层去除样式、脚本和图形标记。不会修改存档；依赖旧楼完整 HTML 的角色卡可关闭。' },
    { id:'memory.hide_history_drafts', title:'隐藏旧楼思考与草稿块', type:'boolean', defaultValue:true, group:'场景归档', description:'仅移除闭合的 draft、thinking、think、thought。' },
    { id:'memory.hide_history_patches', title:'隐藏旧楼变量补丁块', type:'boolean', defaultValue:true, group:'场景归档', description:'仅移除闭合的 update、UpdateVariable、json_patch。卡片依赖历史状态变化时可关闭。' },
    { id:'memory.history_hidden_tags', title:'自定义隐藏旧楼标签名', type:'string', defaultValue:'', group:'场景归档', placeholder:'cot, scratchpad', description:'逗号分隔，只匹配完整标签名，不支持通配符或正则。留空不额外隐藏。' },
    { id: 'memory.vector_recall', title: '使用已配置的嵌入连接辅助找回原文', type: 'boolean', defaultValue: true, group: '场景归档', mobileWeight: 'advanced', description: '会向嵌入服务发送本轮线索与少量候选原文，可能产生费用。关闭、未配置或连接失败时仍可在本地检索。' },
    { id: 'memory.high', title: '开始归档的高水位（%）', type: 'number', defaultValue: 75, group: '场景归档', mobileWeight: 'advanced', validation: { min: 2, max: 99, step: 1 } },
    { id: 'memory.low', title: '停止归档的低水位（%）', type: 'number', defaultValue: 45, group: '场景归档', mobileWeight: 'advanced', validation: { min: 1, max: 98, step: 1 } },
    { id: 'sampler.tokenizer', type: 'select', defaultValue: 'auto', group: '核心采样 (Core Sampling)', title: 'Token 分词器', mobileWeight: 'advanced',
        description: '自动匹配已知 GPT 模型的词表；其他模型使用 cl100k 估算。计数不含厂商隐藏消息包装及图片成本。',
        options: ['auto', 'cl100k_base', 'o200k_base', 'estimate'].map(value => ({ value, label: value })) },
    {
        id: 'api.connection_profiles',
        type: 'string',
        defaultValue: '[]',
        group: '模型与连接 (Connection)',
        title: '已保存模型渠道',
        description: '保存的多套剧情模型连接方案，每套包含协议、地址、密钥、模型以及推理与后处理默认参数。',
        mobileWeight: 'advanced',
    },
    {
        id: 'api.active_profile',
        type: 'string',
        defaultValue: '',
        group: '模型与连接 (Connection)',
        title: '当前模型渠道',
        description: '当前选用的剧情模型渠道标识。',
        mobileWeight: 'essential',
    },
    {
        id: 'api.chat_completion_source',
        type: 'select',
        defaultValue: 'openai',
        group: '模型与连接 (Connection)',
        title: '推理源协议 (Completion Source)',
        description: '选择后端大模型请求协议。完全动态传递，不绑定特定写死厂商。',
        mobileWeight: 'essential',
        options: [
            { value: 'openai', label: 'OpenAI / 兼容接口 (OpenAI-Compatible)' },
            { value: 'openai-responses', label: 'OpenAI Responses' },
            { value: 'claude', label: 'Anthropic Claude' },
            { value: 'makersuite', label: 'Google Gemini (AI Studio)' },
            { value: 'vertexai', label: 'Google Vertex AI' },
            { value: 'deepseek', label: 'DeepSeek 官方' },
            { value: 'openrouter', label: 'OpenRouter' },
            { value: 'custom', label: '自定义端点 (Custom Endpoint)' },
        ],
    },
    {
        id: 'api.custom_url',
        type: 'string',
        defaultValue: 'https://api.openai.com/v1',
        group: '模型与连接 (Connection)',
        title: 'API 基础地址 (Base URL)',
        description: '兼容 OpenAI / Claude / Gemini 的反向代理或官方接口地址。',
        mobileWeight: 'essential',
        placeholder: 'https://api.example.com/v1',
    },
    {
        id: 'api.model',
        type: 'string',
        defaultValue: 'gpt-4o',
        group: '模型与连接 (Connection)',
        title: '模型标识 (Model ID)',
        description: '发送给上游端点的模型名称（例如 claude-3-7-sonnet、deepseek-chat、gemini-2.5-pro）。',
        mobileWeight: 'essential',
        placeholder: '输入或选择模型 ID',
    },
    {
        id: 'api.key',
        type: 'secret',
        defaultValue: '',
        group: '模型与连接 (Connection)',
        title: 'API Key',
        description: '保存在当前浏览器的连接凭据，仅在发送请求时交给所选服务。',
        mobileWeight: 'essential',
    },
    {
        id: 'api.stream',
        type: 'boolean',
        defaultValue: true,
        group: '模型与连接 (Connection)',
        title: '流式输出 (Streaming SSE)',
        description: '开启后实时逐字渲染回复并流式触发沙盒状态栏更新。',
        mobileWeight: 'essential',
    },
    {
        id: 'sampler.temperature',
        type: 'number',
        defaultValue: 0.95,
        group: '核心采样 (Core Sampling)',
        title: '温度 (Temperature)',
        description: '控制回复的随机性与创造力。数值越高越发散，越低越稳定。',
        mobileWeight: 'essential',
        validation: { min: 0, max: 2, step: 0.01 },
    },
    {
        id: 'sampler.max_tokens',
        type: 'number',
        defaultValue: DEFAULT_RESPONSE_TOKENS,
        group: '核心采样 (Core Sampling)',
        title: '单次最大回复长度 (Max Tokens)',
        description: '单次生成允许输出的最大 Token 数量，默认 16,384；这是上限，模型可以提前结束。',
        mobileWeight: 'essential',
        validation: { min: 64, max: 65536, step: 64 },
    },
    {
        id: 'sampler.context_max_tokens',
        type: 'number',
        defaultValue: DEFAULT_CONTEXT_TOKENS,
        group: '核心采样 (Core Sampling)',
        title: '上下文预算上限 (Context Window)',
        description: '默认 262,144 Token，供提示词、历史、世界书及回复预留共同使用；请按所用模型的实际上下文容量调整。',
        mobileWeight: 'essential',
        validation: { min: 1024, max: 2000000, step: 1024 },
    },
    {
        id: 'sampler.top_p',
        type: 'number',
        defaultValue: 0.95,
        group: '高阶采样 (Advanced Sampling)',
        title: '核采样 (Top P)',
        description: '仅从累积概率达到 P 的候选词中采样（1.0 为不截断）。',
        mobileWeight: 'advanced',
        validation: { min: 0, max: 1, step: 0.01 },
    },
    {
        id: 'sampler.top_k',
        type: 'number',
        defaultValue: 0,
        group: '高阶采样 (Advanced Sampling)',
        title: 'Top K 采样',
        description: '仅保留概率最高的前 K 个候选词（0 表示禁用）。',
        mobileWeight: 'advanced',
        validation: { min: 0, max: 500, step: 1 },
    },
    {
        id: 'sampler.min_p',
        type: 'number',
        defaultValue: 0.05,
        group: '高阶采样 (Advanced Sampling)',
        title: '最小相对概率 (Min P)',
        description: '按最高概率词的比例设置动态截断下限，能在高温度下依然保持逻辑连贯。',
        mobileWeight: 'advanced',
        validation: { min: 0, max: 1, step: 0.01 },
    },
    {
        id: 'sampler.frequency_penalty',
        type: 'number',
        defaultValue: 0,
        group: '高阶采样 (Advanced Sampling)',
        title: '频率惩罚 (Frequency Penalty)',
        description: '根据词语在文中已出现的次数施加惩罚，抑制复读。',
        mobileWeight: 'advanced',
        validation: { min: -2, max: 2, step: 0.05 },
    },
    {
        id: 'sampler.presence_penalty',
        type: 'number',
        defaultValue: 0,
        group: '高阶采样 (Advanced Sampling)',
        title: '存在惩罚 (Presence Penalty)',
        description: '只要词语出现过即施加惩罚，鼓励引入新话题与新词汇。',
        mobileWeight: 'advanced',
        validation: { min: -2, max: 2, step: 0.05 },
    },
    {
        id: 'sampler.reasoning_effort',
        type: 'select',
        defaultValue: 'auto',
        group: '思考与推理 (Reasoning)',
        title: '思考强度 (Reasoning Effort)',
        description: '针对支持推理链（Thinking / Reasoning）的模型控制思考预算。',
        mobileWeight: 'standard',
        options: [
            { value: 'auto', label: '自动 / 模型默认 (Auto)' },
            { value: 'low', label: '轻量思考 (Low)' },
            { value: 'medium', label: '均衡思考 (Medium)' },
            { value: 'high', label: '深度思考 (High)' },
            { value: 'max', label: '极限思考 (Max)' },
        ],
    },
    {
        id: 'sampler.prompt_post_processing',
        type: 'select',
        defaultValue: 'auto',
        group: '高阶采样 (Advanced Sampling)',
        title: '提示词后处理 (Prompt Post-Processing)',
        description: '控制发给模型前的角色合并与转换策略，兼容 SillyTavern 的 Semi-strict / Strict / Merge / Single 模式。默认跟随预设配置。',
        mobileWeight: 'advanced',
        options: [
            { value: 'auto', label: '跟随预设 (Auto)' },
            { value: 'none', label: '无 (None)' },
            { value: 'merge', label: '合并连续同角色 (Merge)' },
            { value: 'merge_tools', label: '合并连续同角色 · 保留工具 (Merge + Tools)' },
            { value: 'semi', label: '半严格 · 仅保留顶部系统 (Semi-strict)' },
            { value: 'semi_tools', label: '半严格 · 保留工具 (Semi-strict + Tools)' },
            { value: 'strict', label: '严格 · 首位用户占位 (Strict)' },
            { value: 'strict_tools', label: '严格 · 保留工具 (Strict + Tools)' },
            { value: 'single', label: '单条用户消息 (Single User Message)' },
        ],
    },
    {
        id: 'sampler.use_sysprompt',
        type: 'select',
        defaultValue: 'auto',
        group: '高阶采样 (Advanced Sampling)',
        title: '原厂系统提示词通道 (Use System Prompt)',
        description: '连接 Gemini / Claude 原厂协议时，是否将开头连续的 system 消息放入独立的 systemInstruction / system 字段；关闭后全部转为 user 消息。',
        mobileWeight: 'advanced',
        options: [
            { value: 'auto', label: '跟随预设（默认开启）' },
            { value: 'on', label: '开启 (System 通道)' },
            { value: 'off', label: '关闭（全部转为 User）' },
        ],
    },
    {
        id: 'lorebook.scan_depth',
        type: 'number',
        defaultValue: 6,
        group: '世界书与管线 (Lorebook & Pipeline)',
        title: '默认世界书扫描楼层数 (Scan Depth)',
        description: '默认往回扫描最近多少条聊天消息来触发世界书关键词。',
        mobileWeight: 'standard',
        validation: { min: 1, max: 100, step: 1 },
    },
    {
        id: 'lorebook.max_recursion_steps',
        type: 'number',
        defaultValue: 4,
        group: '世界书与管线 (Lorebook & Pipeline)',
        title: '最大递归触发层数 (Max Recursion)',
        description: '世界书条目内容再次触发其他世界书条目的最大递归深度（防止死循环）。',
        mobileWeight: 'advanced',
        validation: { min: 0, max: 16, step: 1 },
    },
    {
        id: 'lorebook.budget_percent',
        type: 'number',
        defaultValue: DEFAULT_WORLDINFO_BUDGET_PERCENT,
        group: '世界书与管线 (Lorebook & Pipeline)',
        title: '世界书预算占比 (%)',
        description: '激活的世界书条目最多可占用的上下文窗口百分比，默认 50%；未使用的额度仍可用于聊天历史。',
        mobileWeight: 'advanced',
        validation: { min: 5, max: 90, step: 5 },
    },
    {
        id: 'sandbox.enable_html_frames',
        type: 'boolean',
        defaultValue: true,
        group: '沙盒与生态兼容 (Sandbox & TavernHelper)',
        title: '启用原生 HTML/状态栏沙盒渲染',
        description: '自动识别消息中的 HTML 块与前端正则，在隔离 iframe 中渲染状态栏并注入 TavernHelper 兼容桥。',
        mobileWeight: 'essential',
    },
    {
        id: 'ui.user_name',
        type: 'string',
        defaultValue: 'User',
        group: '界面与身份 (Identity & UI)',
        title: '对话称呼 ({{user}})',
        description: '在提示词宏 {{user}} 和对话流中展示的当前用户名。',
        mobileWeight: 'essential',
    },
];

function buildInitialRegistryState(): SchemaRegistryState {
    const fields: Record<string, SchemaFieldDescriptor> = {};
    const groupsOrder: string[] = [];
    const values: Record<string, unknown> = {};

    for (const descriptor of BUILTIN_SAMPLER_AND_UI_SCHEMAS) {
        fields[descriptor.id] = descriptor;
        values[descriptor.id] = descriptor.defaultValue;
        if (!groupsOrder.includes(descriptor.group)) {
            groupsOrder.push(descriptor.group);
        }
    }

    try {
        const raw = globalThis.localStorage?.getItem('tt:modern:schema_values');
        if (raw) {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object') {
                Object.assign(values, parsed);
            }
        }
    } catch {
        // Ignore storage errors.
    }

    return { fields, groupsOrder, values };
}

export const schemaRegistryStore = createReactiveStore<SchemaRegistryState>(() => buildInitialRegistryState());
export const isStorySetting = (key: string) => /^(sampler\.|lorebook\.)/.test(key)
    || ['mvu.mode', 'mvu.automatic', 'mvu.update_chat', 'mvu.sendas_assistant', 'mvu.preset', 'mvu.prompt_strategy', 'mvu.random_header', 'mvu.disable_thinking', 'mvu.pseudo_stream'].includes(key);
export function storySettings() { return Object.fromEntries(Object.entries(schemaRegistryStore.getState().values).filter(([key]) => isStorySetting(key))); }
registerSnapshotSource('story_settings', storySettings);
registerSnapshotSource('local_settings', () => Object.fromEntries(Object.entries(schemaRegistryStore.getState().values).filter(([key]) => !isStorySetting(key))));
export async function hydrateStorySettings() {
    const [local, story] = await Promise.all([
        platformStorage.loadSnapshot<Record<string, unknown> | null>('local_settings', null),
        platformStorage.loadSnapshot<Record<string, unknown> | null>('story_settings', null),
    ]);
    schemaRegistryStore.setState(draft => { Object.assign(draft.values, local, story); });
}

export function setSchemaValue(id: string, value: unknown): void {
    setSchemaValues({ [id]: value });
}

/** Apply a preset as one settings change and one local storage write. */
export function setSchemaValues(values: Record<string, unknown>, persist = true): void {
    schemaRegistryStore.setState((draft) => {
        for (const [id, value] of Object.entries(values)) {
        const descriptor = draft.fields[id];
        let coerced = value;
        if (descriptor?.type === 'number') {
            const num = id === 'api.context_window' && (value == null || String(value).trim() === '') ? defaultConnectionLimit : Number(value);
            if (Number.isFinite(num)) {
                const min = descriptor.validation?.min;
                const max = descriptor.validation?.max;
                coerced = min !== undefined && num < min ? min : max !== undefined && num > max ? max : num;
            }
        } else if (descriptor?.type === 'boolean') {
            coerced = Boolean(value);
        }
        draft.values[id] = coerced;
        }
        if (persist) try {
            globalThis.localStorage?.setItem('tt:modern:schema_values', JSON.stringify(draft.values));
        } catch {
            // Ignore storage errors.
        }
    });
    if (persist) void persistRegisteredSnapshots().catch(error => globalThis.dispatchEvent?.(new CustomEvent('tipsy-storage-error', { detail: String(error) })));
}

export function getSchemaValue<T = unknown>(id: string, fallback?: T): T {
    const state = schemaRegistryStore.getState();
    if (id in state.values) {
        return state.values[id] as T;
    }
    if (id in state.fields) {
        return state.fields[id]!.defaultValue as T;
    }
    return fallback as T;
}

export function getSchemaValues(): Record<string, unknown> { return { ...schemaRegistryStore.getState().values }; }



