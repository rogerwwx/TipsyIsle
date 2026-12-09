/**
 * 大字符串去重（Intern）池。
 *
 * 用于在快照解码（workspace_snapshot / workspace_assets / branchStates）和
 * postMessage 跨 iframe 反序列化后，将完全相同的 >= 4 KB 字符串折叠为同一个
 * V8 字符串实例，避免数十份 character.rawData / replaceString / 脚本副本重复占堆。
 *
 * 池本身带容量上限与 15 秒空闲自动清空：对象图之间已经共享的引用在清空后依然保持共享，
 * 而被用户删除或替换的旧字符串不会被池永久强引用阻止 GC。
 */

export const MIN_INTERN_STRING_CHARS = 4096;
const MAX_POOL_ENTRIES = 512;
const MAX_POOL_CHARS = 24 * 1024 * 1024;
const IDLE_CLEAR_MS = 15_000;

const pool = new Map<string, string[]>();
let entryCount = 0;
let totalChars = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleIdleClear(): void {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        idleTimer = undefined;
        clearLargeStringPool();
    }, IDLE_CLEAR_MS);
    const timerRef: unknown = idleTimer;
    if (typeof timerRef === 'object' && timerRef !== null && 'unref' in timerRef && typeof (timerRef as { unref?: () => void }).unref === 'function') {
        (timerRef as { unref: () => void }).unref();
    }
}

function fingerprint(value: string): string {
    const len = value.length;
    const mid = len >>> 1;
    return `${len}:${value.slice(0, 32)}:${value.slice(mid, mid + 32)}:${value.slice(-32)}`;
}

function evictOldest(): void {
    const first = pool.entries().next();
    if (first.done) return;
    const [key, bucket] = first.value;
    pool.delete(key);
    entryCount -= bucket.length;
    for (const item of bucket) totalChars -= item.length;
}

function internLargeStringInternal(value: string, scheduleTimer: boolean): string {
    if (typeof value !== 'string' || value.length < MIN_INTERN_STRING_CHARS) return value;
    if (scheduleTimer) scheduleIdleClear();
    const key = fingerprint(value);
    const bucket = pool.get(key);
    if (bucket) {
        for (let i = 0; i < bucket.length; i++) {
            if (bucket[i] === value) {
                // 刷新 LRU 位置，保持热字符串在队尾。
                pool.delete(key);
                pool.set(key, bucket);
                return bucket[i];
            }
        }
        bucket.push(value);
        pool.delete(key);
        pool.set(key, bucket);
    } else {
        pool.set(key, [value]);
    }
    entryCount += 1;
    totalChars += value.length;
    while (entryCount > MAX_POOL_ENTRIES || (totalChars > MAX_POOL_CHARS && pool.size > 1)) {
        evictOldest();
    }
    return value;
}

/** 若字符串长度 >= 4 KB，则返回共享的规范字符串实例（内容严格 ===）。 */
export function internLargeString(value: string): string {
    return internLargeStringInternal(value, true);
}

const DEFAULT_SKIP_KEYS = new Set(['formatted', 'streamPreview']);

/**
 * 原地遍历新解码或 postMessage 传来的对象图，把重复的大字符串折叠为共享引用。
 * 跳过瞬态渲染字段（如 formatted / streamPreview），避免临时大 HTML 污染池。
 */
export function internLargeStringsInPlace<T>(
    root: T,
    skipKeys: ReadonlySet<string> = DEFAULT_SKIP_KEYS,
): T {
    if (typeof root === 'string') return internLargeString(root) as unknown as T;
    if (!root || typeof root !== 'object') return root;
    const visited = new WeakSet<object>();
    const stack: unknown[] = [root];
    let touched = false;
    while (stack.length) {
        const current = stack.pop();
        if (!current || typeof current !== 'object') continue;
        if (visited.has(current)) continue;
        visited.add(current);
        if (Array.isArray(current)) {
            for (let i = 0; i < current.length; i++) {
                const item = current[i];
                if (typeof item === 'string') {
                    if (item.length >= MIN_INTERN_STRING_CHARS) {
                        current[i] = internLargeStringInternal(item, false);
                        touched = true;
                    }
                } else if (item && typeof item === 'object') {
                    stack.push(item);
                }
            }
            continue;
        }
        const proto = Object.getPrototypeOf(current);
        if (proto !== Object.prototype && proto !== null) continue;
        const record = current as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (skipKeys.has(key)) continue;
            const value = record[key];
            if (typeof value === 'string') {
                if (value.length >= MIN_INTERN_STRING_CHARS) {
                    record[key] = internLargeStringInternal(value, false);
                    touched = true;
                }
            } else if (value && typeof value === 'object') {
                stack.push(value);
            }
        }
    }
    if (touched) scheduleIdleClear();
    return root;
}

export function clearLargeStringPool(): void {
    if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
    }
    pool.clear();
    entryCount = 0;
    totalChars = 0;
}

export function largeStringPoolStats(): { entries: number; buckets: number; totalChars: number } {
    return { entries: entryCount, buckets: pool.size, totalChars };
}
