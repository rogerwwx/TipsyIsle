import type { RankedRecall } from '../pipeline/episodic-recall';
import { readLimited } from '../plugins/native/bytes';
import { untilAbort } from '../plugins/native/abortable';
import { detectRuntimeFlavor } from './platform-bridge';
import { platformFetch } from './native-runtime';

const cache = new Map<string,Float32Array>();
export async function recallSimilarities(ranked: RankedRecall[], query: string, settings: Record<string,unknown>, parent: AbortSignal) {
    const scores = new Map<string,number>();
    const base = String(settings['vectors.url'] ?? '').trim(), model = String(settings['vectors.model'] ?? '').trim(), key = String(settings['vectors.key'] ?? '').trim();
    if (settings['memory.vector_recall'] === false || !base || !model || !(key || settings['vectors.enabled'] || base !== 'https://api.openai.com/v1' || model !== 'text-embedding-3-small')) return scores;
    try {
        const endpoint = new URL(base);
        if (!['https:','http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash) return scores;
        endpoint.pathname = endpoint.pathname.replace(/\/(?:embeddings|chat\/completions)\/?$|\/$/,'') + '/embeddings';
        const signal = AbortSignal.any([parent,AbortSignal.timeout(3500)]);
        const pool = ranked.slice(0,24);
        for (let index = 0; index < Math.min(8,ranked.length); index++) {
            const doc = ranked[Math.floor(index*ranked.length/8)]; if (!pool.includes(doc)) pool.push(doc);
        }
        const samples = pool.map(({doc,start}) => doc.node.content.slice(start,start+600));
        const fingerprint = (text: string) => JSON.stringify([endpoint.href,model,text]);
        const inputs = [...new Set([query,...samples])], missing = inputs.filter(text => !cache.has(fingerprint(text)));
        const vectors = new Map(inputs.map(text => [text,cache.get(fingerprint(text))]));
        if (missing.length) {
            const body = { model, input:missing }, gateway = await untilAbort(detectRuntimeFlavor(),signal) === 'local-gateway';
            const response = gateway ? await fetch('/api/tipsy-isle/llm/artifact',{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({url:endpoint.href,key,body})})
                : await platformFetch(endpoint.href,{method:'POST',signal,redirect:'error',credentials:'omit',headers:{'Content-Type':'application/json',...(key && {Authorization:`Bearer ${key}`})},body:JSON.stringify(body)});
            if (!response.ok) { await response.body?.cancel(); return scores; }
            const data = JSON.parse(await (await readLimited(response,4*1024*1024,signal)).text()).data;
            if (!Array.isArray(data) || data.length !== missing.length) return scores;
            const seen = new Set<number>();
            for (const {index,embedding} of data) {
                if (!Number.isInteger(index) || index < 0 || index >= missing.length || seen.has(index) || !Array.isArray(embedding) || !embedding.length || embedding.length > 4096 || !embedding.every(Number.isFinite)) return scores;
                seen.add(index);
                const norm = Math.hypot(...embedding); if (!Number.isFinite(norm) || norm === 0) return scores;
                vectors.set(missing[index],Float32Array.from(embedding,value => value/norm));
            }
            for (const text of missing) { if (cache.size >= 512) cache.delete(cache.keys().next().value!); cache.set(fingerprint(text),vectors.get(text)!); }
        }
        const needle = vectors.get(query)!;
        pool.forEach(({doc},index) => { const vector = vectors.get(samples[index])!;
            if (needle.length === vector.length) scores.set(doc.node.id,needle.reduce((sum,value,position) => sum+value*vector[position],0)); });
    } catch { parent.throwIfAborted(); }
    return scores;
}
