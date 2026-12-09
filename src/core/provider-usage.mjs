const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export function providerUsage(protocol = 'openai') {
    const usage = {};
    let uncached, reportedInput, misses, candidates, thoughts;
    function set(key, value) { if (count(value) !== undefined) usage[key] = value; }
    return packet => {
        const raw = packet?.message?.usage ?? packet?.response?.usage ?? packet?.usage;
        if (protocol.startsWith('google') || protocol === 'gemini') {
            const meta = packet?.usageMetadata;
            set('prompt_tokens',meta?.promptTokenCount);
            set('prompt_cache_hit_tokens',meta?.cachedContentTokenCount);
            candidates = count(meta?.candidatesTokenCount) ?? candidates;
            thoughts = count(meta?.thoughtsTokenCount) ?? thoughts;
            if (candidates !== undefined || thoughts !== undefined) set('completion_tokens', (candidates ?? 0) + (thoughts ?? 0));
        } else if (raw) {
            if (protocol.startsWith('anthropic')) {
                uncached = count(raw.input_tokens) ?? uncached;
                set('prompt_cache_hit_tokens',raw.cache_read_input_tokens);
                set('cache_write_tokens',raw.cache_creation_input_tokens);
                if (uncached !== undefined || usage.prompt_cache_hit_tokens !== undefined || usage.cache_write_tokens !== undefined)
                    set('prompt_tokens',(uncached ?? 0) + (usage.prompt_cache_hit_tokens ?? 0) + (usage.cache_write_tokens ?? 0));
            } else {
                set('prompt_cache_hit_tokens',raw.prompt_tokens_details?.cached_tokens ?? raw.input_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens);
                set('cache_write_tokens',raw.cache_write_tokens ?? raw.prompt_cache_miss_tokens);
                reportedInput = count(raw.prompt_tokens ?? raw.input_tokens) ?? reportedInput;
                misses = count(raw.prompt_cache_miss_tokens) ?? misses;
                if (reportedInput !== undefined) set('prompt_tokens', reportedInput);
                else if (misses !== undefined && usage.prompt_cache_hit_tokens !== undefined) set('prompt_tokens', usage.prompt_cache_hit_tokens + misses);
            }
            set('completion_tokens',raw.completion_tokens ?? raw.output_tokens);
        }
        return Object.keys(usage).length ? {...usage} : undefined;
    };
}

const unsupported = new Set();
function rejectsStreamOptions(text) {
    const field = /\bstream_options\b/i;
    const rejection = /unknown|unrecogni[sz]ed|unsupported|not supported|not allowed|extra_forbidden|extra inputs|unexpected|not permitted|does not support|不支持|未知|不允许/i;
    const matches = value => {
        if (typeof value === 'string') return field.test(value) && rejection.test(value);
        if (Array.isArray(value)) return value.some(matches);
        if (!value || typeof value !== 'object') return false;
        const param = value.param ?? value.loc?.at?.(-1);
        if (param != null) return field.test(String(param)) && rejection.test(`${value.code} ${value.type} ${value.message ?? value.msg}`);
        return matches(value.error ?? value.detail ?? value.message);
    };
    try { return matches(JSON.parse(text)); } catch { return matches(text); }
}
export async function withStreamUsage(key, enabled, send, signal) {
    if (!enabled || unsupported.has(key)) return send(false);
    const response = await send(true);
    if (response.status !== 400) return response;
    const text = await response.clone().text().catch(() => '');
    if (!rejectsStreamOptions(text)) return response;
    await response.body?.cancel();
    signal?.throwIfAborted();
    if (unsupported.size >= 128) unsupported.delete(unsupported.values().next().value);
    unsupported.add(key);
    return send(false);
}
