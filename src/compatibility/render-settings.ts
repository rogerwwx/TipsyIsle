export const DEFAULT_HELPER_RENDER_DEPTH = 5;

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
