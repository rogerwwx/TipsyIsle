import { z } from 'zod';
import { Inflate } from 'fflate';
export const supportsGroupReferences = (protocol: string) => ['openai', 'gemini', 'novelai'].includes(protocol);
export function imageProtocol<Protocol extends string>(protocol: Protocol, model: string, hostname: string): Protocol | 'moss' {
    return protocol === 'openai' && (/moss/i.test(model) || /(?:mosi\.cn|siliconflow)/i.test(hostname)) ? 'moss' : protocol;
}
import type { ImageModelRequest } from '../../../packages/plugin-sdk/index.js';

export type { ImagePromptReceipt } from '../../../packages/plugin-sdk/index.js';

const id = z.string().min(1).max(480), prompt = z.string().max(16000), unit = z.number().min(0).max(1);
export const ratio = z.enum(['1:1','3:2','2:3','4:3','3:4','16:9','9:16','21:9']);
export const mediaRefSchema = z.discriminatedUnion('source', [z.strictObject({source:z.literal('media'), id}), z.strictObject({source:z.literal('character.avatar'), characterId:id}), z.strictObject({source:z.literal('persona.avatar'), route:z.strictObject({chatId:id,routeId:id})}), z.strictObject({source:z.literal('story.gallery'), characterId:id, path:id}), z.strictObject({source:z.literal('card.asset'), characterId:id, assetId:id})]);
const ref = mediaRefSchema;
const groupMember = z.strictObject({ name: z.string().min(1).max(100), position: z.enum(['left','right','center','foreground','background']).optional(), wardrobe: id.optional() });
const imageReference = z.strictObject({image:ref,role:z.enum(['character','style','composition']),subject:id.optional(),weight:unit.optional(),members:z.array(groupMember).min(2).max(4).optional()});
export const imageRequest = z.strictObject({kind:z.literal('image'), connection:id, singleSubmission:z.literal(true).optional(), prompt:prompt.min(1), size:z.string().regex(/^\d{2,4}x\d{2,4}$|^auto$/).optional(), negativePrompt:prompt.optional(), aspectRatio:ratio.optional(), seed:z.number().int().min(0).max(0xffffffff).optional(), references:z.array(imageReference).max(8).optional(), actors:z.array(z.strictObject({name:id.optional(),prompt,negativePrompt:prompt.optional(),center:z.strictObject({x:unit,y:unit}).optional(),reference:ref.optional()})).max(8).optional(),workflow:z.strictObject({profile:id, params:z.record(id,z.union([id,z.boolean(),z.number().finite()])).optional()}).optional()});
export function describeReference(reference: Pick<NonNullable<ImageModelRequest['references']>[number], 'role' | 'subject' | 'members'>, index: number) {
    if (!reference.members?.length) return `Reference Image ${index + 1} (${reference.role}): ${reference.subject ?? ''}`;
    const positions = {left:'on the left',right:'on the right',center:'in the center',foreground:'in the foreground',background:'in the background'};
    const mapping = reference.members.map(member => `${member.name}${member.position ? ` is ${positions[member.position]}` : ''}`).join('; ');
    const overrides = reference.members.flatMap(member => member.wardrobe ? [`${member.name}: ${member.wardrobe}.`] : []).join(' ');
    return `Reference Image ${index + 1} (Group): ${mapping}. These positions identify people in the reference only. Preserve identities separately; use this shot's wardrobe, pose and composition. ${overrides}`.trim();
}
export function dimensions(data: ImageModelRequest) {
    if (data.size && data.size !== 'auto') { const [width,height] = data.size.split('x').map(Number); if(width*height>16777216 || !width || !height) throw new Error('图片尺寸超出限制'); return { width,height }; }
    const [width,height] = (data.aspectRatio ?? '1:1').split(':').map(Number); return { width:Math.round(16*Math.sqrt(width/height))*64, height:Math.round(16*Math.sqrt(height/width))*64 };
}
export function novelDimensions(data: ImageModelRequest) {
    if (data.size && data.size !== 'auto') return dimensions(data);
    switch (data.aspectRatio) {
        case '3:2':
        case '4:3':
        case '16:9':
            return { width: 1216, height: 832 };
        case '2:3':
        case '3:4':
        case '9:16':
            return { width: 832, height: 1216 };
        case '21:9':
            return { width: 1472, height: 704 };
        default:
            return { width: 1024, height: 1024 };
    }
}
export function composition(data: ImageModelRequest) { return [data.prompt,...(data.actors ?? []).map(actor => `${actor.name ?? 'Subject'}${actor.center ? ` at (${actor.center.x}, ${actor.center.y})` : ''}: ${actor.prompt}`)].join('\n'); }
const UNSAFE_AVOID_TERM = /(?:breast|busty|chest|cleavage|curv|boob|巨乳|胸)/i;
export function safeAvoidClause(negativePrompt?: string): string {
    if (!negativePrompt) return '';
    return negativePrompt
        .split(/[,;]+/)
        .map((part) => part.trim())
        .filter((part) => part.length > 0 && !UNSAFE_AVOID_TERM.test(part))
        .join(', ')
        .slice(0, 220)
        .replace(/[,\s]+$/, '');
}
const NOVEL_AI_V5_MEDIUM = 'nai-diffusion-5-full-medium';
const NOVEL_AI_V5_MODELS = new Set(['nai-diffusion-5-full', 'nai-diffusion-5-curated', NOVEL_AI_V5_MEDIUM]);
const NOVEL_AI_V5_HEAVY_NEGATIVE = 'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page';

export function isNovelAiV5(model: string): boolean {
    return NOVEL_AI_V5_MODELS.has(model.toLowerCase());
}

export function isNovelAiV5Medium(model: string): boolean {
    return model.toLowerCase() === NOVEL_AI_V5_MEDIUM;
}

export function novelRequest(model: string, data: ImageModelRequest, refs: { role: string; data: string; weight: number }[], seed: number) {
    const v5 = isNovelAiV5(model);
    const medium = isNovelAiV5Medium(model);
    const character = refs.filter(item => item.role === 'character');
    const style = v5 ? [] : refs.filter(item => item.role !== 'character');
    const structured = v5 || /nai-diffusion-4/i.test(model);
    const negative = medium ? NOVEL_AI_V5_HEAVY_NEGATIVE : data.negativePrompt ?? '';
    const useCoords = !!data.actors?.length;
    const captions = (negative: boolean) => (data.actors ?? []).map(actor => ({
        char_caption: negative ? (medium ? '' : actor.negativePrompt ?? '') : actor.prompt,
        centers: [actor.center ?? { x: .5, y: .5 }],
    }));

    return {
        model,
        action: 'generate',
        input: structured ? data.prompt : composition(data),
        parameters: {
            params_version: v5 ? 4 : 3,
            ...novelDimensions(data),
            seed,
            steps: medium ? 14 : v5 ? 23 : 28,
            scale: v5 ? 7 : 5,
            sampler: 'k_euler_ancestral',
            noise_schedule: 'karras',
            n_samples: 1,
            negative_prompt: negative,
            ...(v5 && { cfg_rescale: 0, ucPreset: 3, deliberate_euler_ancestral_bug: false, prefer_brownian: true }),
            ...(structured && {
                use_coords: useCoords,
                v4_prompt: { caption: { base_caption: data.prompt, char_captions: captions(false) }, use_coords: useCoords, use_order: true },
                v4_negative_prompt: { caption: { base_caption: negative, char_captions: captions(true) }, ...(v5 && { legacy_uc: false }) },
            }),
            ...(character.length && {
                director_reference_images: character.map(item => item.data),
                director_reference_strength_values: character.map(item => item.weight),
                director_reference_secondary_strength_values: character.map(() => v5 ? 0 : 0.2),
                director_reference_information_extracted: character.map(() => 1),
                director_reference_descriptions: character.map(() => ({ caption: { base_caption: 'character', char_captions: [] }, legacy_uc: false })),
            }),
            ...(style.length && {
                reference_image_multiple: style.map(item => item.data),
                reference_strength_multiple: style.map(item => item.weight),
                reference_information_extracted_multiple: style.map(() => 1),
            }),
        },
    };
}
export function novelImage(bytes: Uint8Array, limit = 20*1024*1024) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength), u16=(at:number)=>view.getUint16(at,true), u32=(at:number)=>view.getUint32(at,true);
    let end=bytes.length-22; for(;end>=Math.max(0,bytes.length-65557);end--) if(u32(end)===0x06054b50 && end+22+u16(end+20)===bytes.length) break;
    if(end<0 || u32(end)!==0x06054b50 || u16(end+4) || u16(end+6) || u16(end+10)>128) throw new Error('无效的生图 ZIP');
    for(let index=0,at=u32(end+16); index<u16(end+10);index++) {
        if(u32(at)!==0x02014b50) throw new Error('无效的 ZIP 目录');
        const name=new TextDecoder().decode(bytes.subarray(at+46,at+46+u16(at+28))), size=u32(at+24), compressed=u32(at+20), local=u32(at+42), method=u16(at+10);
        if(/\.(?:png|webp|jpe?g)$/i.test(name)) {
            if(!size || size>limit || u16(at+8)&1 || u32(local)!==0x04034b50 || ![0,8].includes(method)) throw new Error('不支持的 ZIP 图像');
            const start=local+30+u16(local+26)+u16(local+28); if(start+compressed>at) throw new Error('ZIP 图像不完整');
            const parts:ArrayBuffer[]=[]; let total=0;
            const add=(part:Uint8Array)=>{total+=part.length;if(total>size)throw new Error('ZIP 解包超过限制');parts.push(new Uint8Array(part).buffer);};
            const raw=bytes.subarray(start,start+compressed); if(method===0) add(raw); else { const inflate=new Inflate(add); for(let offset=0;offset<raw.length;offset+=4096) inflate.push(raw.subarray(offset,offset+4096),offset+4096>=raw.length); }
            if(total!==size)throw new Error('ZIP 图像长度不符'); return new Blob(parts,{type:/\.png$/i.test(name)?'image/png':/\.webp$/i.test(name)?'image/webp':'image/jpeg'});
        }
        at+=46+u16(at+28)+u16(at+30)+u16(at+32);
    }
    throw new Error('ZIP 中没有图像');
}
const graphSchema=z.record(z.string().regex(/^[\w-]{1,80}$/),z.object({class_type:id,inputs:z.record(z.string(),z.json()),_meta:z.object({title:z.string()}).optional()}));
export type Graph=z.infer<typeof graphSchema>;
export type Slots=Record<string,[string,string]>;
export function workflow(text:string) {
    if(text.length>512000)throw new Error('工作流过大');const graph=graphSchema.parse(JSON.parse(text)), slots:Slots={};
    if(Object.keys(graph).length>2048)throw new Error('工作流节点过多');
    function walk(value:unknown,match:(node:Graph[string])=>string|undefined,seen=new Set<string>()):[string,string]|undefined {
        if(!Array.isArray(value))return; const key=String(value[0]),node=graph[key]; if(!node || seen.has(key))return;seen.add(key);
        const input=match(node);if(input)return [key,input];for(const edge of Object.values(node.inputs)){ const found=walk(edge,match,seen);if(found)return found; }
    }
    for(const [key,node] of Object.entries(graph)) {
        if(/^(KSampler|SamplerCustom)/.test(node.class_type)) {
            const seed='noise_seed' in node.inputs?'noise_seed':'seed'; if(seed in node.inputs)slots.seed=[key,seed];else {const noise=walk(node.inputs.noise,other=> 'noise_seed' in other.inputs?'noise_seed':undefined);if(noise)slots.seed=noise;}
            for(const [edge,slot] of [['positive','prompt'],['negative','negativePrompt']]) {const found=walk(node.inputs[edge],other=>/^CLIPTextEncode/.test(other.class_type)?'text':undefined);if(found)slots[slot]=found;}
        }
        if(/^Empty(?:SD3)?LatentImage$/.test(node.class_type)){slots.width=[key,'width'];slots.height=[key,'height'];}
        if(node.class_type==='LoadImage'){const consumer=Object.values(graph).find(other=>Object.values(other.inputs).some(edge=>Array.isArray(edge)&&edge[0]===key));slots[/style|风格/i.test(`${node._meta?.title} ${consumer?.class_type}`)?'styleRef':'charRef']=[key,'image'];}
    }
    return {graph,slots};
}
