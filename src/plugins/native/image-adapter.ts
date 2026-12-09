import type { ImageModelRequest, Permission } from '../../../packages/plugin-sdk/index.js';
import { isNativeRuntime, platformFetch } from '../../core/native-runtime';
import { detectRuntimeFlavor } from '../../core/platform-bridge';
import { fromBase64, readLimited, toBase64 } from './bytes';
import { httpEndpoint, type Connection } from './connections';
import { PluginApiError } from './errors';
import { adaptComfyGraphWithoutCharRef, composition, describeReference, dimensions, imageProtocol, isNovelAiV5, novelImage, novelRequest, safeAvoidClause, supportsGroupReferences, usesNovelAiV5PreciseStyle, workflow, type ImagePromptReceipt } from './image-protocol';
import { mediaLimit } from './media';
import { resolveReference } from './media-ref';

const novelV5PortraitReferenceSizes: [number, number][] = [
    ...Array.from({ length: 13 }, (_, index): [number, number] => [256, 4096 - index * 64]),
    [320, 3264], [320, 3200], [320, 3136], [320, 3072], [320, 3008], [320, 2944], [320, 2880], [320, 2816], [320, 2752],
    [384, 2688], [384, 2624], [384, 2560], [384, 2496], [384, 2432], [384, 2368],
    [448, 2304], [448, 2240], [448, 2176], [448, 2112], [512, 2048], [512, 1984], [512, 1920], [512, 1856],
    [576, 1792], [576, 1728], [576, 1664], [640, 1600], [640, 1536], [704, 1472], [704, 1408],
    [768, 1344], [768, 1280], [832, 1216], [896, 1152], [960, 1088], [1024, 1024],
];

export type BackgroundImagePlan = {
    url: string; headers: Record<string,string>; body: string | FormData;
    output: 'openai' | 'gemini' | 'webui' | 'zip' | 'binary';
    poll?: { kind:'moss' | 'comfy'; root: string; intervalMs: number; attempts: number };
    uploads?: { file: FormData; node: string; input: string }[];
    approvedOrigin: string;
    seed?: number;
    receipt: ImagePromptReceipt;
    preservePng: boolean;
};

function novelV5ReferenceSize(width: number, height: number): [number, number] {
    const ratio = Math.log(Math.min(width, height) / Math.max(width, height));
    const distance = ([candidateWidth, candidateHeight]: [number, number]) => Math.abs(ratio - Math.log(candidateWidth / candidateHeight));
    const [targetWidth, targetHeight] = novelV5PortraitReferenceSizes.reduce((best, candidate) =>
        distance(candidate) < distance(best) ? candidate : best);
    return width > height ? [targetHeight, targetWidth] : [targetWidth, targetHeight];
}

async function normalizeReferenceBlob(blob: Blob, protocol: string, role: string, novelV5: boolean, group: boolean): Promise<Blob> {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return blob;
    let bitmap: ImageBitmap;
    try {
        bitmap = await createImageBitmap(blob);
    } catch {
        return blob;
    }
    try {
        if (protocol === 'novelai' && (role === 'character' || novelV5 && role === 'style')) {
            if (novelV5) {
                const [width, height] = novelV5ReferenceSize(bitmap.width, bitmap.height);
                if (width === bitmap.width && height === bitmap.height) return blob;
                const scale = group ? Math.min(width / bitmap.width, height / bitmap.height) : Math.max(width / bitmap.width, height / bitmap.height);
                const drawWidth = Math.round(bitmap.width * scale);
                const drawHeight = Math.round(bitmap.height * scale);
                const canvas = new OffscreenCanvas(width, height);
                const ctx = canvas.getContext('2d');
                if (!ctx) return blob;
                if (group) { ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, width, height); }
                ctx.drawImage(bitmap, -Math.floor((drawWidth - width) / 2), -Math.floor((drawHeight - height) / 2), drawWidth, drawHeight);
                return await canvas.convertToBlob({ type: 'image/png' });
            }
            const ratio = bitmap.width / Math.max(1, bitmap.height);
            const [targetW, targetH] = ratio < 0.85 ? [1024, 1536] : ratio > 1.18 ? [1536, 1024] : [1472, 1472];
            const scale = Math.min(targetW / bitmap.width, targetH / bitmap.height);
            const drawW = Math.max(1, Math.round(bitmap.width * scale));
            const drawH = Math.max(1, Math.round(bitmap.height * scale));
            const dx = Math.floor((targetW - drawW) / 2);
            const dy = Math.floor((targetH - drawH) / 2);
            const canvas = new OffscreenCanvas(targetW, targetH);
            const ctx = canvas.getContext('2d');
            if (!ctx) return blob;
            ctx.fillStyle = '#000000';
            ctx.fillRect(0, 0, targetW, targetH);
            ctx.drawImage(bitmap, dx, dy, drawW, drawH);
            return await canvas.convertToBlob({ type: 'image/png' });
        }
        const maxEdge = Math.max(bitmap.width, bitmap.height);
        if (maxEdge > 1536 || blob.size > 1_500_000) {
            const scale = maxEdge > 1536 ? 1536 / maxEdge : 1;
            const targetW = Math.max(1, Math.round(bitmap.width * scale));
            const targetH = Math.max(1, Math.round(bitmap.height * scale));
            const canvas = new OffscreenCanvas(targetW, targetH);
            const ctx = canvas.getContext('2d');
            if (!ctx) return blob;
            ctx.drawImage(bitmap, 0, 0, targetW, targetH);
            return await canvas.convertToBlob({ type: blob.type === 'image/png' ? 'image/png' : 'image/webp', quality: 0.92 });
        }
        return blob;
    } catch {
        return blob;
    } finally {
        bitmap.close();
    }
}

type ImageResult = {blob: Blob; seed?: number; promptReceipt: ImagePromptReceipt};
export function generateImage(connection:Connection,data:ImageModelRequest,owner:string,permissions:Permission[],signal:AbortSignal):Promise<ImageResult>;
export function generateImage(connection:Connection,data:ImageModelRequest,owner:string,permissions:Permission[],signal:AbortSignal,prepare:true):Promise<BackgroundImagePlan>;
export async function generateImage(
    connection: Connection,
    data: ImageModelRequest,
    owner: string,
    permissions: Permission[],
    signal: AbortSignal,
    prepare = false,
): Promise<ImageResult | BackgroundImagePlan> {
    const base = httpEndpoint(connection.baseUrl);
    const protocol = imageProtocol(connection.providerKind ?? 'openai', connection.model, base.hostname);
    const gateway = (await detectRuntimeFlavor()) === 'local-gateway';
    const root = base.href
        .replace(/\/(?:images\/(?:edits|generations)|ai\/generate-image|sdapi\/v1\/txt2img|prompt|chat\/completions)\/?$/, '')
        .replace(/\/$/, '');

    const novelV5 = protocol === 'novelai' && isNovelAiV5(connection.model);
    const preciseStyle = novelV5 && usesNovelAiV5PreciseStyle(connection.model);
    const references = (data.references ?? []).filter((item) => !novelV5 || item.role === 'character' || preciseStyle && item.role === 'style');
    for (const actor of data.actors ?? []) {
        if (actor.reference && !references.some((item) => (!preciseStyle || item.role === 'character') && JSON.stringify(item.image) === JSON.stringify(actor.reference))) {
            references.push({ image: actor.reference, role: 'character', subject: actor.name });
        }
    }

    if (references.some(reference => reference.members) && (!connection.supportsComboRef || !connection.maxRefImages || references.length > connection.maxRefImages || !supportsGroupReferences(protocol))) {
        throw new PluginApiError('INVALID_ARGUMENT', '此图片连接未启用组合参考图，或参考图数量超过上限');
    }
    const refs: (NonNullable<ImageModelRequest['references']>[number] & { blob: Blob; weight: number })[] = [];
    if (protocol !== 'moss') {
        let total = 0;
        for (const ref of references) {
            try {
                const rawBlob = await resolveReference(owner, ref.image, permissions, signal);
                const blob = await normalizeReferenceBlob(rawBlob, protocol, ref.role, novelV5, !!ref.members);
                if ((total += blob.size) > mediaLimit) throw new Error('参考图合计超过 20 MiB');
                refs.push({ blob,image:ref.image, role: ref.role, subject: ref.subject, members: ref.members, weight: ref.weight ?? (preciseStyle ? 0.9 : 0.8) });
            } catch (error) {
                if (data.singleSubmission || signal.aborted || error instanceof PluginApiError) throw error;
                if (error instanceof Error && error.message === '参考图合计超过 20 MiB') throw error;
                console.warn('[lumina] 跳过不可用的参考图:', error);
            }
        }
    }

    const encoded = async () =>
        Promise.all(refs.map(async (ref) => ({ ...ref, data: toBase64(new Uint8Array(await ref.blob.arrayBuffer())) })));

    const sendRequest = async (path: string, body?: unknown, protocolOverride = protocol): Promise<Response> => {
        const url = `${root}/${path}`;
        const method = body === undefined ? 'GET' : 'POST';
        const multipart = body instanceof FormData;
        const headers: Record<string, string> = multipart ? {} : { 'Content-Type': 'application/json' };
        if (connection.apiKey) {
            if (protocolOverride === 'gemini') headers['x-goog-api-key'] = connection.apiKey;
            else headers.Authorization = `Bearer ${connection.apiKey}`;
        }
        if (gateway) {
            const payload = new Request(url, {
                method,
                headers,
                body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
            });
            return fetch('/api/tipsy-isle/llm/image', {
                method: 'POST',
                signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    url,
                    method,
                    protocol: protocolOverride,
                    key: connection.apiKey,
                    contentType: payload.headers.get('content-type'),
                    ...(multipart
                        ? { binary: toBase64(new Uint8Array(await payload.arrayBuffer())) }
                        : { body }),
                }),
            });
        }
        return platformFetch(url, {
            method,
            signal,
            credentials: 'omit',
            redirect: 'error',
            ...(isNativeRuntime() && { maxRedirections: 0 }),
            headers,
            body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
        }, false, true);
    };

    const readErrorDetail = async (response: Response): Promise<string> => {
        try {
            const reader = response.body?.getReader?.();
            if (!reader) {
                await response.body?.cancel?.();
                return '';
            }
            let received = new Uint8Array(0);
            while (received.length < 768) {
                const { done, value } = await reader.read();
                if (done || !value) break;
                const take = value.subarray(0, 768 - received.length);
                const next = new Uint8Array(received.length + take.length);
                next.set(received);
                next.set(take, received.length);
                received = next;
            }
            void reader.cancel().catch(() => {});
            const text = new TextDecoder().decode(received).trim();
            if (!text) return '';
            try {
                const parsed = JSON.parse(text) as { error?: { message?: unknown }; message?: unknown };
                const msg = parsed?.error?.message ?? parsed?.message;
                if (typeof msg === 'string' && msg.trim()) return msg.trim().slice(0, 140);
            } catch {
                // Non-JSON or truncated error body; return compact text below.
            }
            return text.replace(/\s+/g, ' ').slice(0, 140);
        } catch {
            return '';
        }
    };

    const request = async (path: string, body?: unknown, protocolOverride = protocol) => {
        const response = await sendRequest(path, body, protocolOverride);
        if (!response.ok) {
            const detail = await readErrorDetail(response);
            throw new Error(detail ? `生图服务返回 ${response.status}（${detail}）` : `生图服务返回 ${response.status}`);
        }
        return response;
    };

    const json = async (path: string, body?: unknown, protocolOverride = protocol) =>
        JSON.parse(await (await readLimited(await request(path, body, protocolOverride), mediaLimit * 2, signal)).text());

    const fromImage = (text: unknown, mime = 'image/png') => {
        if (typeof text !== 'string' || text.length > mediaLimit * 1.4) throw new Error('没有可读取的图像');
        return new Blob([fromBase64(text)], { type: mime });
    };

    const fetchResultUrl = async (rawUrl: string): Promise<Blob> => {
        const url = httpEndpoint(rawUrl);
        if (
            (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.origin !== base.origin) ||
            (typeof location !== 'undefined' && location.origin === url.origin)
        ) {
            throw new Error('不允许的结果地址');
        }
        if (gateway) {
            const response = await fetch('/api/tipsy-isle/llm/image', {
                method: 'POST',
                signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    url: url.href,
                    method: 'GET',
                    protocol: 'result_url',
                    approvedOrigin: base.origin,
                }),
            });
            if (!response.ok) {
                await response.body?.cancel();
                throw new Error('读取结果失败');
            }
            return readLimited(response, mediaLimit, signal);
        }
        const response = await platformFetch(url.href, {
            signal,
            redirect: 'error',
            credentials: 'omit',
            ...(isNativeRuntime() && { maxRedirections: 0 }),
        }, false, true);
        if (!response.ok) throw new Error('读取结果失败');
        return readLimited(response, mediaLimit, signal);
    };

    const seed = data.seed ?? crypto.getRandomValues(new Uint32Array(1))[0];
    const prompt = composition(data);
    const avoid = safeAvoidClause(data.negativePrompt);
    const naturalPrompt = avoid ? `${prompt}\nAvoid: ${avoid}` : prompt;
    const size = dimensions(data);
    let submittedRefs=refs;
    const receipt = (positive?: string, negative?: string, extra: ImagePromptReceipt['sections'] = []): ImagePromptReceipt => ({
        model: connection.model,
        references:[...submittedRefs.map(ref=>({image:ref.image,label:ref.members?.length?`${ref.members.map(member=>member.name).join(' + ')} · 组合图`:ref.role==='character'?`${ref.subject || '角色'} · 单人图`:ref.role==='style'?'画风参考':'构图参考'})),...(data.actors??[]).flatMap(actor=>actor.name && !submittedRefs.some(ref=>ref.subject===actor.name || ref.members?.some(member=>member.name===actor.name) || actor.reference && JSON.stringify(actor.reference)===JSON.stringify(ref.image))?[{label:`${actor.name} · 仅文字`}]:[])],
        sections: [...(positive ? [{ label: '正向提示词', text: positive }] : []), ...(negative ? [{ label: '负向提示词', text: negative }] : []), ...extra],
    });
    const plan = (path:string, body:unknown, output:BackgroundImagePlan['output'], promptReceipt:ImagePromptReceipt, fixedSeed?:number, poll?:BackgroundImagePlan['poll'], uploads?:BackgroundImagePlan['uploads']):BackgroundImagePlan => ({
        url:`${root}/${path}`, approvedOrigin:base.origin,
        headers:{...(body instanceof FormData ? {} : {'content-type':'application/json'}), ...(connection.apiKey && (protocol==='gemini' ? {'x-goog-api-key':connection.apiKey} : {authorization:`Bearer ${connection.apiKey}`}))},
        body:body instanceof FormData ? body : JSON.stringify(body), output, poll, uploads, seed:fixedSeed, receipt:promptReceipt, preservePng:!!connection.preservePng,
    });

    if (protocol === 'novelai') {
        const encodedRefs = await encoded();
        let body = novelRequest(connection.model, data, encodedRefs, seed);
        const novelReceipt = () => receipt(body.input, body.parameters.negative_prompt, body.parameters.v4_prompt?.caption.char_captions.flatMap((actor, index) => {
            const name = data.actors?.[index]?.name || `角色 ${index + 1}`;
            const negative = body.parameters.v4_negative_prompt?.caption.char_captions[index]?.char_caption;
            return [{ label: `${name} · 正向`, text: actor.char_caption }, ...(negative ? [{ label: `${name} · 负向`, text: negative }] : [])];
        }));
        if (prepare) return plan('ai/generate-image',body,'zip',novelReceipt(),seed);
        let response: Response;
        if (encodedRefs.length) {
            response = await sendRequest('ai/generate-image', body);
            if (!response.ok) {
                await response.body?.cancel();
                if (!data.singleSubmission && [400, 402, 403].includes(response.status)) {
                    body = novelRequest(connection.model, data, [], seed);
                    submittedRefs=[];
                    response = await request('ai/generate-image', body);
                } else {
                    throw new Error(`生图服务返回 ${response.status}`);
                }
            }
        } else {
            response = await request('ai/generate-image', body);
        }
        return {
            seed,
            promptReceipt: novelReceipt(),
            blob: novelImage(
                new Uint8Array(
                    await (
                        await readLimited(response, mediaLimit + 65536, signal)
                    ).arrayBuffer(),
                ),
            ),
        };
    }

    if (protocol === 'gemini') {
        const parts: ({ text: string } | { inlineData: { mimeType: string; data: string } })[] = [];
        for (const [index, item] of (await encoded()).entries()) {
            parts.push(
                { text: item.members ? describeReference(item, index) : `${item.role} reference: ${item.subject ?? ''}` },
                { inlineData: { mimeType: item.blob.type, data: item.data } },
            );
        }
        parts.push({ text: naturalPrompt });
        const path = `models/${encodeURIComponent(connection.model.replace(/^models\//, ''))}:generateContent`;
        const body = {
                contents: [{ role: 'user', parts }],
                generationConfig: {
                    responseModalities: ['IMAGE'],
                    ...(data.aspectRatio && { imageConfig: { aspectRatio: data.aspectRatio } }),
                },
        };
        const promptReceipt = receipt(naturalPrompt, undefined, parts.flatMap((part, index) =>
            'text' in part && index < parts.length - 1 ? [{ label: `参考图 ${index / 2 + 1} · 说明`, text: part.text }] : []));
        if (prepare) return plan(path,body,'gemini',promptReceipt);
        const result = await json(path,body);
        const image = result.candidates?.[0]?.content?.parts?.find((part: { inlineData?: unknown }) => part.inlineData)?.inlineData;
        return { blob: fromImage(image?.data, image?.mimeType), promptReceipt };
    }

    if (protocol === 'webui') {
        const images = (await encoded()).map((item) => item.data);
        const body = {
            prompt,
            negative_prompt: data.negativePrompt ?? '',
            seed,
            ...size,
            override_settings: { sd_model_checkpoint: connection.model },
            override_settings_restore_afterwards: true,
            ...(images.length && {
                alwayson_scripts: {
                    controlnet: { args: images.map((image) => ({ enabled: true, module: 'reference_only', image })) },
                },
            }),
        };
        if (prepare) return plan('sdapi/v1/txt2img',body,'webui',receipt(prompt,data.negativePrompt),seed);
        const result = await json('sdapi/v1/txt2img',body);
        return { blob: fromImage(result.images?.[0]), seed: JSON.parse(result.info ?? '{}').seed ?? seed, promptReceipt: receipt(prompt, data.negativePrompt) };
    }

    if (protocol === 'comfyui') {
        if (data.workflow && data.workflow.profile !== 'default') throw new Error('工作流不存在');
        const { graph, slots } = workflow(connection.workflowText ?? '');
        Object.assign(slots, connection.slotOverrides);
        const values: Record<string, unknown> = { prompt, negativePrompt: data.negativePrompt ?? '', seed, ...size };
        const uploads=new Map<string,typeof refs[number]>();
        const preparations=new Map<string, {file:FormData;node:string;input:string}>();
        for (const item of refs) {
            const slot = item.role === 'style' ? 'styleRef' : 'charRef';
            if (!slots[slot] || Object.hasOwn(values, slot)) continue;
            const form = new FormData();
            form.append('image', item.blob, `tipsy-${crypto.randomUUID()}.${item.blob.type.split('/')[1]}`);
            if (prepare) {
                const [node,input]=slots[slot];
                const token=`tipsy-${crypto.randomUUID()}`;
                values[slot]=token; uploads.set(token,item);
                preparations.set(slot,{file:form,node,input});
                continue;
            }
            const uploaded = await json('upload/image', form);
            values[slot] = uploaded.name;
            uploads.set(uploaded.name,item);
        }
        for (const [slot, [node, input]] of Object.entries(slots)) {
            if (Object.hasOwn(values, slot)) graph[node].inputs[input] = values[slot] as string | number;
        }
        if (!Object.hasOwn(values, 'charRef')) adaptComfyGraphWithoutCharRef(graph, slots);
        for (const [key, value] of Object.entries(data.workflow?.params ?? {})) {
            if (!['seed', 'width', 'height'].includes(key) || !slots[key] || typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > (key === 'seed' ? 0xffffffff : 4096)) {
                throw new Error('无效工作流参数');
            }
            const [node, input] = slots[key];
            graph[node].inputs[input] = value;
        }
        submittedRefs=[...new Set(['charRef','styleRef'].flatMap(slot=>{const edge=slots[slot],ref=edge && uploads.get(String(graph[edge[0]].inputs[edge[1]]));return ref?[ref]:[];}))];
        const workflowReceipt = () => receipt(undefined, undefined, (['prompt', 'negativePrompt'] as const).flatMap(slot => {
            const edge = slots[slot];
            const text = edge && graph[edge[0]].inputs[edge[1]];
            return typeof text === 'string' && text ? [{label:slot === 'prompt' ? '工作流注入 · 正向' : '工作流注入 · 负向',text}] : [];
        }));
        if (prepare) return plan('prompt',{prompt:graph,client_id:crypto.randomUUID()},'binary',workflowReceipt(),seed,{kind:'comfy',root,intervalMs:800,attempts:360},[...preparations.values()]);
        const result = await json('prompt', { prompt: graph, client_id: crypto.randomUUID() });
        if (!/^[\w-]{1,100}$/.test(result.prompt_id ?? '')) throw new Error('无效的工作流队列号');
        for (;;) {
            signal.throwIfAborted();
            const history = (await json(`history/${result.prompt_id}`))[result.prompt_id];
            if (history?.status?.status_str === 'error') throw new Error('工作流执行失败');
            const image = (Object.values(history?.outputs ?? {}) as { images?: { filename: string; subfolder: string; type: string }[] }[])
                .flatMap((row) => row.images ?? [])[0];
            if (image) {
                return {
                    seed,
                    promptReceipt: workflowReceipt(),
                    blob: await readLimited(
                        await request('view?' + new URLSearchParams({ filename: image.filename, subfolder: image.subfolder, type: image.type })),
                        mediaLimit,
                        signal,
                    ),
                };
            }
            await new Promise((resolve) => setTimeout(resolve, 800));
        }
    }

    if (protocol === 'moss') {
        const sizeString = data.size && data.size !== 'auto' ? data.size : `${size.width}x${size.height}`;
        const body = {
            model: connection.model,
            prompt,
            size: sizeString,
            ...(/siliconflow/i.test(base.hostname) && { image_size: sizeString }),
            ...(data.negativePrompt && { negative_prompt: data.negativePrompt }),
            seed,
        };
        if (prepare) return plan('images/generations',body,'openai',receipt(body.prompt,body.negative_prompt),seed,{kind:'moss',root,intervalMs:1000,attempts:180});
        let result = await json('images/generations', body);
        if (typeof result.task_id === 'string' && !result.data?.length && !result.images?.length && !result.output?.images?.length) {
            if (!/^[\w-]{1,120}$/.test(result.task_id)) throw new Error('无效的 MOSS 任务号');
            for (let attempt = 0; attempt < 180; attempt++) {
                signal.throwIfAborted();
                const polled = await json(`tasks/${encodeURIComponent(result.task_id)}`);
                const status = String(polled.status ?? '').toLowerCase();
                if (['failed', 'error', 'cancelled'].includes(status)) {
                    throw new Error(polled.error?.message ?? 'MOSS 生图任务失败');
                }
                if (['success', 'succeeded', 'completed'].includes(status) || polled.output?.images?.length || polled.data?.length) {
                    result = polled;
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, 1000));
            }
        }
        const image =
            result.data?.[0] ??
            result.images?.[0] ??
            result.output?.images?.[0] ??
            (typeof result.output?.url === 'string' ? { url: result.output.url } : undefined);
        const resolvedSeed = typeof result.seed === 'number' ? result.seed : seed;
        if (typeof image?.url === 'string') {
            return { seed: resolvedSeed, blob: await fetchResultUrl(image.url), promptReceipt: receipt(body.prompt, body.negative_prompt) };
        }
        return { seed: resolvedSeed, blob: fromImage(image?.b64_json), promptReceipt: receipt(body.prompt, body.negative_prompt) };
    }

    const body = {
        model: connection.model,
        prompt: refs.length ? `${refs.map(describeReference).join('\n')}\n${naturalPrompt}` : naturalPrompt,
        ...(data.size || data.aspectRatio ? { size: data.size ?? `${size.width}x${size.height}` } : {}),
    };
    type OpenAiImagePayload = {
        data?: { url?: string; b64_json?: string }[];
        images?: { url?: string; b64_json?: string }[];
    };
    let result: OpenAiImagePayload | undefined;
    if (refs.length) {
        const form = new FormData();
        for (const [key, value] of Object.entries(body)) form.append(key, value);
        for (const ref of refs) form.append('image[]', ref.blob, `reference.${ref.blob.type.split('/')[1]}`);
        if (prepare) return plan('images/edits',form,'openai',receipt(body.prompt));
        const editRes = await sendRequest('images/edits', form);
        if (editRes.ok) {
            const parsed = JSON.parse(await (await readLimited(editRes, mediaLimit * 2, signal)).text()) as OpenAiImagePayload;
            const editImage = parsed?.data?.[0] ?? parsed?.images?.[0];
            if (editImage?.url || editImage?.b64_json) {
                result = parsed;
            } else {
                if (data.singleSubmission) throw new Error('图片回执未知，不自动再次提交');
                submittedRefs=[];
                body.prompt = naturalPrompt;
                result = await json('images/generations', body);
            }
        } else {
            if (data.singleSubmission || [401, 403, 429].includes(editRes.status)) {
                const detail = await readErrorDetail(editRes);
                throw new Error(detail ? `生图服务返回 ${editRes.status}（${detail}）` : `生图服务返回 ${editRes.status}`);
            }
            await editRes.body?.cancel();
            submittedRefs=[];
            body.prompt = naturalPrompt;
            result = await json('images/generations', body);
        }
    } else {
        if (prepare) return plan('images/generations',body,'openai',receipt(body.prompt));
        result = await json('images/generations', body);
    }

    const image = result?.data?.[0] ?? result?.images?.[0];
    if (typeof image?.url === 'string') {
        const dataUri = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(image.url.trim());
        if (dataUri) {
            return { blob: fromImage(dataUri[2].replace(/\s+/g, ''), dataUri[1].toLowerCase()), promptReceipt: receipt(body.prompt) };
        }
        return { blob: await fetchResultUrl(image.url), promptReceipt: receipt(body.prompt) };
    }
    return { blob: fromImage(image?.b64_json), promptReceipt: receipt(body.prompt) };
}
