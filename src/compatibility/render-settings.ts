export const DEFAULT_HELPER_RENDER_DEPTH = 5;
export const INITIAL_CHAT_DOM_WINDOW = 40;
export const CHAT_DOM_WINDOW_STEP = 40;

const VUE_HINT_PATTERN = /\b(?:Vue|createApp|createSSRApp|defineComponent|defineAsyncComponent|reactive|computed|watchEffect|v-if|v-else|v-for|v-model|v-show|v-bind|v-on|v-html|v-text|v-slot)\b|@(?:click|change|input|submit|keydown|keyup|mouseenter|mouseleave)\b|:(?:class|style|disabled|src|href|value|key)\s*=|from\s+['"]vue['"]|<script[^>]+vue/i;

export function helperRenderDepth(value: unknown): number {
    const depth = Number(value);
    return Number.isFinite(depth) ? Math.max(0, Math.floor(depth)) : 0;
}

export function effectiveHelperRenderDepth(depth: number): number {
    return depth > 0 ? depth : DEFAULT_HELPER_RENDER_DEPTH;
}

/** Keep the opening page and latest N floors in the active render window; older floors hydrate lazily without pre-expanding heavy HTML/variables. */
export function preloadsMessageHtml(index: number, total: number, depth: number): boolean {
    return index === 0 || index >= total - effectiveHelperRenderDepth(depth);
}

/** 仅在消息 HTML 源码实际用到 Vue 特性时注入完整 Vue 浏览器运行时，避免纯 HTML/CSS 状态栏重复编译 Vue。 */
export function needsVueRuntime(source: string): boolean {
    return VUE_HINT_PATTERN.test(source);
}

/** 计算聊天 DOM 窗口：保留第 0 楼开场页与最新 visibleTailCount 楼，其余较早楼层折叠在顶部入口之后按批加载。 */
export function computeChatDomWindow(total: number, visibleTailCount: number): { windowStart: number; hiddenCount: number } {
    if (total <= 1) return { windowStart: total, hiddenCount: 0 };
    const tail = Math.max(1, Math.floor(visibleTailCount));
    const windowStart = Math.max(1, total - tail);
    return { windowStart, hiddenCount: Math.max(0, windowStart - 1) };
}

/** 将当前 DOM 窗口内的紧凑索引映射回完整消息数组索引（第 0 楼与末尾 visibleTailCount 楼）。 */
export function chatDomWindowCursor(total: number, visibleTailCount: number): {
    count: number;
    windowStart: number;
    hiddenCount: number;
    sourceIndex: (renderedIndex: number) => number;
} {
    const { windowStart, hiddenCount } = computeChatDomWindow(total, visibleTailCount);
    const count = hiddenCount > 0 ? 1 + (total - windowStart) : total;
    return {
        count,
        windowStart,
        hiddenCount,
        sourceIndex: (renderedIndex: number) => (hiddenCount > 0 && renderedIndex > 0 ? windowStart - 1 + renderedIndex : renderedIndex),
    };
}
