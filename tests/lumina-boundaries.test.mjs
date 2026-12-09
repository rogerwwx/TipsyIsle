import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { zipSync } from 'fflate';

async function fixture(contents, replacements={}, define={}) {
    const result=await build({stdin:{contents,resolveDir:process.cwd()},bundle:true,platform:'node',format:'esm',write:false,define,plugins:[{name:'io-fixtures',setup(builder){builder.onResolve({filter:/.*/},args=>Object.hasOwn(replacements,args.path)?{path:args.path,namespace:'io-fixtures'}:null);builder.onLoad({filter:/.*/,namespace:'io-fixtures'},args=>({contents:replacements[args.path],resolveDir:process.cwd()}));}}]});
    return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
}
const {generateImage}=await fixture(`export {generateImage} from './src/plugins/native/image-adapter'`,{
    '../../core/platform-bridge':`export const detectRuntimeFlavor=async()=>'browser-offline'`,
    '../../core/native-runtime':`export const platformFetch=(...args)=>globalThis.fetch(...args);export const isNativeRuntime=()=>false`,
    './connections':`export const httpEndpoint=value=>new URL(value)`, './media-ref':`export const resolveReference=async(owner, ref)=>{if(ref.id==='unsupported-vibe')throw new Error('unsupported reference was read');return new Blob(['reference'],{type:'image/png'});}`, './media':`export const mediaLimit=20*1024*1024`,
});
test('director policies migrate atomically once and affect only the authorized owner after restart',async()=>{
    const id='dev.tipsy-isle.lumina-director',key='native_plugin_model_connections',policyKey='lumina_connection_policies_v1';
    const row={label:'图片',kinds:['image'],model:'custom',providerKind:'openai',source:'openai',baseUrl:'https://example.com',apiKey:'private'};
    const disk={[key]:[{...row,id:'a',maxRefImages:3,supportsComboRef:true,backendCapabilities:{backendProfile:'gpt-image'}},{...row,id:'b'}]},writes=[];
    globalThis.__studioDisk={loadSnapshot:async(key,fallback)=>structuredClone(disk[key]??fallback),saveSnapshots:async(next)=>{writes.push(Object.keys(next));Object.assign(disk,JSON.parse(JSON.stringify(next)));}};
    const start=(nonce)=>fixture(`export * from './src/plugins/native/connections';export const boot=${nonce}`,{
        '../../core/platform-bridge':`export const detectRuntimeFlavor=async()=>'browser-offline';export const platformStorage=globalThis.__studioDisk`,
        '../../compatibility/mvu-connection':`export const resolveMvuConnection=()=>({})`,'../../registry/schema-registry':`export const getSchemaValues=()=>({})`,
        '../../store/persistence':`let tail=Promise.resolve();export const enqueuePersistentOperation=fn=>tail=tail.then(fn,fn)`,
    });
    try{const first=await start(1);await first.loadConnections();assert.deepEqual(writes,[[key,policyKey]]);assert.equal(disk[key][0].maxRefImages,undefined);assert.equal(disk[key][0].apiKey,'private');
        await first.saveDirectorPolicy('b',{maxRefImages:2},true);await Promise.all([first.saveDirectorPolicy('a',{maxRefImages:4}),first.saveDirectorPolicy('b',{supportsComboRef:true})]);
        const second=await start(2),before=writes.length;await second.loadConnections();assert.equal(writes.length,before);
        const choices=await second.connectionChoices(false,id);assert.deepEqual(choices.map(item=>[item.id,item.maxRefImages,item.supportsComboRef]),[['b',2,true],['a',4,true]]);
        assert.equal(choices[1].backendCapabilities.backendProfile,'gpt-image');assert.ok(!JSON.stringify([choices,disk[policyKey]]).includes('private'));
        assert.equal((await second.authorizedConnection('b','image',['b'],id)).maxRefImages,2);await assert.rejects(second.authorizedConnection('b','image',['a'],id));
        assert.equal((await second.connectionChoices(false,'another-plugin'))[0].maxRefImages,undefined);
        await second.saveDirectorPolicy('a',{maxRefImages:undefined});assert.equal(disk[policyKey].byId.a.maxRefImages,undefined);
    }finally{delete globalThis.__studioDisk;}
});
test('all image adapters perform their expected HTTP exchange and preserve the WebUI seed',async t=>{
    const image='aW1hZ2U=',zip=zipSync({'frame.png':Buffer.from('image')});
    const routes=[];t.mock.method(globalThis,'fetch',async(url,init)=>{const path=new URL(url).pathname;const data=init.body instanceof FormData?init.body:init.body&&JSON.parse(init.body);routes.push(path);
        if(path.endsWith('edits')){assert.ok(data.get('image[]') instanceof Blob);return Response.json({data:[{b64_json:image}]});}
        if(path.endsWith('generations'))return Response.json({data:[{b64_json:image}]});
        if(path.endsWith(':generateContent')){assert.ok(data.contents[0].parts[1].inlineData.data);assert.equal(init.headers['x-goog-api-key'],'host-key');return Response.json({candidates:[{content:{parts:[{inlineData:{data:image,mimeType:'image/png'}}]}}]});}
        if(path.endsWith('/txt2img')){assert.equal(data.alwayson_scripts.controlnet.args.length,1);return Response.json({images:[image],info:'{"seed":7}'});}
        if(path.endsWith('/generate-image')){assert.equal(data.parameters.director_reference_images.length,1);return new Response(zip);}
        if(path.endsWith('/upload/image')){assert.ok(data.get('image') instanceof Blob);return Response.json({name:'ref.png'});}
        if(path.endsWith('/prompt')){assert.equal(data.prompt.node.inputs.image,'ref.png');return Response.json({prompt_id:'job'});}
        if(path.endsWith('/history/job'))return Response.json({job:{outputs:{out:{images:[{filename:'result.png',subfolder:'',type:'output'}]}}}});
        if(path.endsWith('/view'))return new Response('image',{headers:{'Content-Type':'image/png'}});throw Error(path);
    });
    const args={kind:'image',prompt:'Rain',connection:'local',references:[{role:'character',image:{source:'media',id:'test'}}]};
    for(const kind of ['openai','gemini','webui','novelai','comfyui','openai']){const conn={baseUrl:'https://image.example',providerKind:kind,apiKey:'host-key',model:kind==='novelai'?'nai-diffusion-4-5-full':'model',workflowText:'{"node":{"class_type":"LoadImage","inputs":{"image":"initial"}}}'};const result=await generateImage(conn,routes.length===0?{...args,references:[]}:args,'owner',['media.manage'],new AbortController().signal);assert.equal(await result.blob.text(),'image');if(kind==='webui')assert.equal(result.seed,7);}
    assert.deepEqual(routes,['/images/generations','/models/model:generateContent','/sdapi/v1/txt2img','/ai/generate-image','/upload/image','/prompt','/history/job','/view','/images/edits']);
});
test('NovelAI V5 sends structured characters and compatible parameters to the ZIP endpoint', async t => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(new URL(url).pathname, '/ai/generate-image');
        requests.push(JSON.parse(init.body));
        return new Response(zipSync({ 'frame.png': Buffer.from('image') }));
    });
    const warn = t.mock.method(console, 'warn', () => {});
    const center = { x: 0.25, y: 0.6 };
    const data = {
        kind: 'image', connection: 'nai', prompt: 'a storm over the harbor', negativePrompt: 'city lights', seed: 7,
        actors: [{ name: 'Lin', prompt: 'silver hair, black raincoat', negativePrompt: 'hat', center,
            reference: { source: 'media', id: 'person' } }],
        references: [{ role: 'composition', image: { source: 'media', id: 'unsupported-vibe' } }],
    };
    for (const [model, medium] of [
        ['nai-diffusion-5-full', false], ['nai-diffusion-5-curated', false], ['nai-diffusion-5-full-medium', true],
    ]) {
        const result = await generateImage({ baseUrl: 'https://image.example', providerKind: 'novelai', model, apiKey: 'host-key' },
            data, 'owner', ['media.manage'], new AbortController().signal);
        assert.equal(await result.blob.text(), 'image');
        const request = requests.at(-1);
        const params = request.parameters;
        assert.equal(request.model, model);
        assert.equal(request.input, medium ? data.prompt : `${data.prompt}, very aesthetic, masterpiece, no text`);
        assert.equal(params.params_version, 4);
        assert.equal(params.steps, medium ? 14 : model.endsWith('-curated') ? 23 : 28);
        assert.equal(params.scale, medium ? 7 : 5.5);
        assert.equal(params.sampler, 'k_euler_ancestral');
        assert.equal(params.cfg_rescale, 0);
        assert.equal(params.noise_schedule, 'karras');
        assert.equal(params.seed, 7);
        assert.deepEqual(params.v4_prompt, { caption: { base_caption: request.input,
            char_captions: [{ char_caption: data.actors[0].prompt, centers: [center] }] }, use_coords: true, use_order: true });
        assert.equal(params.negative_prompt, params.v4_negative_prompt.caption.base_caption);
        if (medium) {
            assert.match(params.negative_prompt, /^lowres, artistic error.*blank page$/);
            assert.ok(!params.negative_prompt.includes(data.negativePrompt));
        } else {
            assert.match(params.negative_prompt,/^lowres, artistic error,.*flat color, simple background, city lights$/);
        }
        assert.deepEqual(params.v4_negative_prompt.caption.char_captions, [{ char_caption: medium ? '' : 'hat', centers: [center] }]);
        assert.deepEqual(params.director_reference_images, [Buffer.from('reference').toString('base64')]);
        assert.deepEqual(params.director_reference_secondary_strength_values, [0]);
        assert.deepEqual(params.director_reference_strength_values, [medium ? 0.8 : 0.9]);
        assert.equal(params.director_reference_descriptions[0].caption.base_caption, medium ? 'character' : 'character&style');
        assert.ok(!Object.keys(params).some(key => key.startsWith('reference_')));
    }
    assert.equal(warn.mock.callCount(), 0);
    assert.equal(requests.length, 3);
});

test('NovelAI V5 uses only one automatic style anchor and honours an explicitly provided style', async t => {
    const requests=[];
    t.mock.method(globalThis,'fetch',async (_url,init)=>{
        requests.push(JSON.parse(init.body).parameters);
        return new Response(zipSync({'frame.png':Buffer.from('image')}));
    });
    const character = id => ({role:'character',image:{source:'media',id}});
    const first = [character('primary'),{...character('secondary'),weight:0.72}];
    const second = [...first,{role:'style',image:{source:'media',id:'style'}}];
    for (const references of [first,second]) {
        await generateImage({baseUrl:'https://image.example',providerKind:'novelai',model:'nai-diffusion-5-full'}, {
            kind:'image',connection:'nai',prompt:'original harbor, masterpiece, very aesthetic, no text',references,
        },'owner',['media.manage'],new AbortController().signal);
    }
    assert.deepEqual(requests.map(params=>params.director_reference_descriptions.map(item=>item.caption.base_caption)),[['character&style','character'],['character','character','style']]);
    assert.deepEqual(requests.map(params=>params.director_reference_strength_values),[[0.9,0.72],[0.9,0.72,0.9]]);
    assert.ok(requests.every(params=>!params.reference_image_multiple && params.v4_prompt.caption.base_caption==='original harbor, very aesthetic, masterpiece, no text'));
});

test('NovelAI V5 connection summaries correct capabilities for already saved connections', async () => {
    const { connectionSummary } = await fixture(`export { connectionSummary } from './src/plugins/native/connections'`, {
        '../../core/platform-bridge': `export const detectRuntimeFlavor=async()=>'browser-offline';export const platformStorage={}`,
        '../../compatibility/mvu-connection': `export const resolveMvuConnection=()=>({})`,
        '../../registry/schema-registry': `export const getSchemaValues=()=>({})`,
        '../../store/persistence': `export const enqueuePersistentOperation=fn=>fn()`,
    });
    const connection = { id: 'nai', label: 'NovelAI', kinds: ['image'], providerKind: 'novelai',
        imageCapabilities: ['aspectRatio', 'styleReference', 'characterReference', 'negativePrompt'] };
    const expected = ['aspectRatio', 'characterReference', 'seed', 'spatialActors'];
    assert.equal(connectionSummary({ ...connection, model: 'nai-diffusion-5-full-medium' }).backendCapabilities.backendProfile, 'nai5-medium');
    assert.equal(connectionSummary({ ...connection, model: 'nai-diffusion-5-curated' }).backendCapabilities.backendProfile, 'nai5');
    assert.equal(connectionSummary({ ...connection, providerKind: 'openai', model: 'nano-banana-2' }).backendCapabilities.backendProfile, 'gemini-image');
    assert.deepEqual(connectionSummary({ ...connection, model: 'nai-diffusion-5-full-medium' }).imageCapabilities, expected);
    assert.deepEqual(connectionSummary({ ...connection, model: 'nai-diffusion-5-full' }).imageCapabilities, [...expected, 'negativePrompt', 'styleReference']);
    assert.deepEqual(connectionSummary({ ...connection, model: 'nai-diffusion-4-5-full' }).imageCapabilities, connection.imageCapabilities);
});

test('NovelAI V5 normalizes reference photos to the closest aspect ratio without V4.5 padding', async t => {
    const draws = [];
    t.mock.method(globalThis, 'fetch', async () => new Response(zipSync({ 'frame.png': Buffer.from('image') })));
    const oldBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
    const oldCanvas = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas');
    t.after(() => {
        if (oldBitmap) Object.defineProperty(globalThis, 'createImageBitmap', oldBitmap);
        else delete globalThis.createImageBitmap;
        if (oldCanvas) Object.defineProperty(globalThis, 'OffscreenCanvas', oldCanvas);
        else delete globalThis.OffscreenCanvas;
    });
    globalThis.createImageBitmap = async () => ({ width: 640, height: 960, close() {} });
    globalThis.OffscreenCanvas = class {
        constructor(width, height) { this.size = [width, height]; }
        getContext() { return {
            fillRect: () => draws.push('padding'),
            drawImage: (bitmap, ...args) => draws.push([...this.size, ...args]),
        }; }
        async convertToBlob() { return new Blob(['normalized'], { type: 'image/png' }); }
    };
    for (const model of ['nai-diffusion-5-full', 'nai-diffusion-4-5-full']) {
        await generateImage({ baseUrl: 'https://image.example', providerKind: 'novelai', model }, {
            kind: 'image', connection: 'nai', prompt: 'harbor',
            references: [{ role: 'character', image: { source: 'media', id: 'portrait' } }],
        }, 'owner', ['media.manage'], new AbortController().signal);
    }
    assert.deepEqual(draws, [[832, 1216, -0, -16, 832, 1248], 'padding', [1024, 1536, 0, 0, 1024, 1536]]);
});

test('moss protocol handles SiliconFlow image_size, async task_id polling, and openai edits->generations fallback', async (t) => {
    let poll = 0;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        const parsed = new URL(url);
        const path = parsed.pathname;
        if (parsed.hostname === 'api.siliconflow.cn' && path.endsWith('/images/generations')) {
            const body = JSON.parse(init.body);
            assert.equal(body.image_size, '1024x1024');
            return Response.json({ images: [{ url: 'https://cdn.siliconflow.cn/out.png' }], seed: 99 });
        }
        if (parsed.hostname === 'cdn.siliconflow.cn') {
            return new Response('sf-img', { headers: { 'Content-Type': 'image/png' } });
        }
        if (parsed.hostname === 'platform.mosi.cn' && path.endsWith('/images/generations')) {
            return Response.json({ task_id: 'moss_t1', status: 'pending' });
        }
        if (parsed.hostname === 'platform.mosi.cn' && path.endsWith('/tasks/moss_t1')) {
            poll++;
            return Response.json(poll === 1 ? { status: 'running' } : { status: 'success', output: { images: [{ url: 'https://cdn.mosi.cn/out.png' }] } });
        }
        if (parsed.hostname === 'cdn.mosi.cn') {
            return new Response('mosi-img', { headers: { 'Content-Type': 'image/png' } });
        }
        if (parsed.hostname === 'openai.example' && path.endsWith('/images/edits')) {
            return new Response('not supported', { status: 404 });
        }
        if (parsed.hostname === 'openai.example' && path.endsWith('/images/generations')) {
            return Response.json({ data: [{ b64_json: 'b2s=' }] });
        }
        throw Error(url);
    });
    const args = { kind: 'image', prompt: 'Night harbor', connection: 'c', references: [{ role: 'character', image: { source: 'media', id: 'x' } }] };
    const sf = await generateImage({ baseUrl: 'https://api.siliconflow.cn/v1', providerKind: 'moss', apiKey: 'k', model: 'OpenMOSS-Team/MOSS-Image-SFT' }, args, 'owner', ['media.manage'], new AbortController().signal);
    assert.equal(await sf.blob.text(), 'sf-img');
    assert.equal(sf.seed, 99);
    const mosi = await generateImage({ baseUrl: 'https://platform.mosi.cn/v1', providerKind: 'moss', apiKey: 'k', model: 'moss-image-sft-1.0' }, args, 'owner', ['media.manage'], new AbortController().signal);
    assert.equal(await mosi.blob.text(), 'mosi-img');
    const fb = await generateImage({ baseUrl: 'https://openai.example/v1', providerKind: 'openai', apiKey: 'k', model: 'flux' }, args, 'owner', ['media.manage'], new AbortController().signal);
    assert.equal(await fb.blob.text(), 'ok');
    let sentPrompt = '';
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
        sentPrompt = JSON.parse(init.body).prompt;
        return Response.json({ data: [{ b64_json: 'b2s=' }] });
    });
    await generateImage(
        { baseUrl: 'https://openai.example/v1', providerKind: 'openai', apiKey: 'k', model: 'gpt-image-2.6-flare' },
        { kind: 'image', prompt: 'Portrait in sunlight', negativePrompt: 'blurry, lowres, huge breasts, overly busty, extra fingers', connection: 'c' },
        'owner',
        ['media.manage'],
        new AbortController().signal,
    );
    assert.match(sentPrompt, /Avoid: blurry, lowres, extra fingers/);
    assert.ok(!/huge breasts|overly busty/i.test(sentPrompt));
});
test('generateImage skips dead remote references while propagating permission errors', async (t) => {
    const resilient = await fixture(`export {generateImage} from './src/plugins/native/image-adapter'`, {
        '../../core/platform-bridge': `export const detectRuntimeFlavor=async()=>'browser-offline'`,
        '../../core/native-runtime': `export const platformFetch=(...args)=>globalThis.fetch(...args);export const isNativeRuntime=()=>false`,
        './connections': `export const httpEndpoint=value=>new URL(value)`,
        './media-ref': `
            import { PluginApiError } from './src/plugins/native/errors';
            export const resolveReference = async (_owner, ref) => {
                if (ref.assetId === 'forbidden') throw new PluginApiError('PERMISSION_DENIED', 'no');
                throw new Error('远程参考图加载失败');
            };
        `,
        './media': `export const mediaLimit=20*1024*1024`,
    });
    t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ b64_json: 'b2s=' }] }));
    const conn = { baseUrl: 'https://openai.example/v1', providerKind: 'openai', apiKey: 'k', model: 'flux' };
    const ok = await resilient.generateImage(
        conn,
        { kind: 'image', prompt: 'Summer shrine', connection: 'c', references: [{ role: 'character', image: { source: 'card.asset', characterId: 'card', assetId: 'dead' } }] },
        'owner',
        ['assets.read'],
        new AbortController().signal,
    );
    assert.equal(await ok.blob.text(), 'ok');
    await assert.rejects(
        resilient.generateImage(
            conn,
            { kind: 'image', prompt: 'Summer shrine', connection: 'c', references: [{ role: 'character', image: { source: 'card.asset', characterId: 'card', assetId: 'forbidden' } }] },
            'owner',
            ['assets.read'],
            new AbortController().signal,
        ),
        { code: 'PERMISSION_DENIED' },
    );

    // Falls back to images/generations when relay returns 503 distributor error for images/edits
    const fallbackRes = await fixture(`export {generateImage} from './src/plugins/native/image-adapter'`, {
        '../../core/platform-bridge': `export const detectRuntimeFlavor=async()=>'browser-offline'`,
        '../../core/native-runtime': `export const platformFetch=(...args)=>globalThis.fetch(...args);export const isNativeRuntime=()=>false`,
        './connections': `export const httpEndpoint=value=>new URL(value)`,
        './media-ref': `export const resolveReference=async()=>new Blob([new Uint8Array([1,2,3])],{type:'image/png'})`,
        './media': `export const mediaLimit=20*1024*1024`,
    });
    const calledUrls = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
        calledUrls.push(String(url));
        if (String(url).endsWith('/images/edits')) {
            return new Response(JSON.stringify({ error: { code: 'model_not_found', message: '无可用渠道' } }), { status: 503 });
        }
        return Response.json({ data: [{ b64_json: 'ZmFsbGJhY2s=' }] });
    });
    const imgOut = await fallbackRes.generateImage(
        conn,
        { kind: 'image', prompt: 'Summer shrine', connection: 'c', references: [{ role: 'character', image: { source: 'media', id: 'ref-1' } }] },
        'owner',
        ['media.manage'],
        new AbortController().signal,
    );
    assert.deepEqual(calledUrls, ['https://openai.example/v1/images/edits', 'https://openai.example/v1/images/generations']);
    assert.equal(await imgOut.blob.text(), 'fallback');
});

const {encodeStoryFile,decodeStoryFile,restoreImages}=await fixture(`export * from './src/core/story-save-format';export {restoreImages} from './src/core/story-plugin-archive'`,{'../plugins/native/media':`export const loadMedia=()=>{throw new Error('unexpected I/O')}`});
test('portable archive opts out cleanly and remaps repeated image handles only once per publisher',async()=>{
    const plugin='dev.tipsy-isle.lumina-director',finger='a'.repeat(64),id=crypto.randomUUID(),newId=crypto.randomUUID(),owner=`${plugin}:${finger}`;
    const bucket={owner:finger,schemaVersion:1,version:1,values:{replyMedia:[{slotId:'one',takes:[{id}],activeTake:0}],stage:{backdropMediaId:id}}};
    const character={id:'card',name:'School',regexScripts:[],alternateGreetings:[]};
    const chat={id:'chat',characterId:'card',activeLeafId:'reply',messages:[{id:'reply',floor:0,role:'assistant',content:'hello',swipes:['hello'],activeSwipeIndex:0,swipeIds:['one'],nativePluginReplies:{one:{[plugin]:bucket}}}],continuation:{variables:{chat:{},global:{}},activeLorebookIds:[],nativePluginRoute:{[plugin]:{...bucket,values:{castRegistry:{Lin:{canonicalMediaId:id}}}}}}};
    const decode=async files=>decodeStoryFile(new File([await encodeStoryFile(chat,character,files)],'fixture.tipsy-story'));
    chat.messages[0].nativeAttachments={one:{[plugin]:{owner:finger,version:2,revision:'r',value:{ref:{source:'media',id}},slots:[]}}};
    const absent=await decode(undefined);assert.equal(absent.chat.messages[0].nativePluginReplies,undefined);assert.equal(absent.chat.messages[0].nativeAttachments,undefined);
    const saved=await decode([{owner,id,mime:'image/png',bytes:new Uint8Array([1,2,3])}]);let count=0;
    const imported=await restoreImages(saved.chat,saved.images,async(key,blob)=>{assert.equal(key,owner);assert.equal(blob.size,3);count++;return newId;});assert.equal(count,1);
    assert.equal(imported.messages[0].nativePluginReplies.one[plugin].values.replyMedia[0].takes[0].id,newId);assert.equal(imported.continuation.nativePluginRoute[plugin].values.castRegistry.Lin.canonicalMediaId,newId);
    assert.equal(imported.messages[0].nativeAttachments.one[plugin].value.ref.id,newId);
    await assert.rejects(restoreImages(saved.chat,[{...saved.images[0],owner:'other'}],async()=>newId));
});
const {scheduleJob}=await fixture(`export {scheduleJob} from './src/plugins/native/jobs'`);
test('route-bound jobs deduplicate concurrent and recently completed arrivals and propagate cancellation',async()=>{
    const controller=new AbortController(),route={chatId:'story',routeId:'one'},cycle={id:'gen',signal:controller.signal};let started=0,aborted=0;
    const work=async(_,signal)=>{started++;await new Promise(resolve=>signal.addEventListener('abort',()=>{aborted++;resolve();},{once:true}));};const job={key:'reply:1',payload:{},generationId:'gen'};
    assert.equal(scheduleJob('owner',job,route,cycle,work),scheduleJob('owner',{key:job.key,payload:{}},route,undefined,work));await Promise.resolve();assert.equal(started,1);controller.abort();await Promise.resolve();assert.equal(aborted,1);assert.throws(()=>scheduleJob('owner',job,route,undefined,work));

    let completedRuns=0;
    const fastWork=async()=>{completedRuns++;};
    const firstId=scheduleJob('owner',{key:'reply:fast-checkpoint',payload:{}},route,undefined,fastWork);
    await new Promise(resolve=>setTimeout(resolve,20));
    const secondId=scheduleJob('owner',{key:'reply:fast-checkpoint',payload:{}},route,undefined,fastWork);
    assert.equal(firstId, secondId);
    assert.equal(completedRuns, 1);
});

test('two background sandboxes send requests before either response without opening a third slot', async t => {
    const { callVm, scheduleJob: schedule, startModel, awaitTask } = await fixture(`
        export { callVm } from './src/plugins/native/vm-client';
        export { scheduleJob } from './src/plugins/native/jobs';
        export { startModel, awaitTask } from './src/plugins/native/tasks';
    `, {
        '../../core/platform-bridge': `export const detectRuntimeFlavor = async () => 'browser-offline'; export const streamLlmCompletion = () => { throw Error('unexpected chat request'); };`,
        '../../core/native-runtime': `export const platformFetch = (...args) => globalThis.fetch(...args); export const isNativeRuntime = () => false; export const compatibilityOrigin = '';`,
        './connections': `export const httpEndpoint = value => new URL(value); export const authorizedConnection = async () => ({ baseUrl: 'https://image.example', model: 'test-model', preservePng: true });`,
        './media-ref': `export const resolveReference = () => { throw Error('unexpected reference'); };`,
        './media': `export const mediaLimit = 20 * 1024 * 1024; export const saveMedia = async (_owner, _label, blob, _signal, receipt) => { if (receipt?.model !== 'test-model' || !receipt.sections[0].text.startsWith('shot-')) throw Error('provider receipt missing'); return { id: await blob.text() }; }; export const transcodeToWebP = blob => blob;`,
    }, { 'import.meta.url': JSON.stringify('file:///plugin-test/vm-client.js') });
    const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    const controllers = [];
    const requests = new Map();
    const completed = [];
    const workers = new Set();
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        assert.equal(new URL(url).pathname, '/images/generations');
        const { prompt, model } = JSON.parse(init.body);
        assert.equal(model, 'test-model');
        return new Promise(resolve => requests.set(prompt, id => resolve(Response.json({ data: [{ b64_json: Buffer.from(id).toString('base64') }] }))));
    });
    class TestWorker {
        constructor() { workers.add(this); }
        postMessage(data) {
            if (data.kind === 'run') {
                this.key = data.job.input.key;
                queueMicrotask(() => this.onmessage({ data: { kind: 'rpc', id: 1, method: 'models.start', args: JSON.stringify(this.key) } }));
            } else {
                completed.push([this.key, JSON.parse(data.value)]);
                queueMicrotask(() => this.onmessage({ data: { kind: 'done', value: data.value } }));
            }
        }
        terminate() { workers.delete(this); }
    }
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TestWorker });
    const realTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
        const timer = realTimeout(callback, delay, ...args);
        if (delay === 30_000) timer.unref();
        return timer;
    });
    t.after(() => {
        controllers.forEach(controller => controller.abort());
        for (const [slot, release] of requests) release(slot);
        if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker);
        else delete globalThis.Worker;
    });
    const route = { chatId: 'story', routeId: 'route' };
    const nextTick = () => new Promise(resolve => setImmediate(resolve));
    for (const key of ['shot-0', 'shot-1', 'shot-2']) {
        const controller = new AbortController();
        controllers.push(controller);
        schedule('lumina', { key, payload: {}, generationId: key }, route, { id: key, signal: controller.signal },
            (job, signal) => callVm({ mode: 'job', code: '', input: job }, signal, async (method, slot) => {
                assert.equal(method, 'models.start');
                const id = await startModel('lumina', { kind: 'image', connection: 'shared', prompt: slot }, ['shared'], signal);
                const task = await awaitTask('lumina', id, signal);
                assert.equal(task.state, 'done', task.error?.message);
                return task.result.media.id;
            }));
    }
    await nextTick();
    assert.deepEqual([...requests.keys()], ['shot-0', 'shot-1']);
    assert.equal(workers.size, 2);
    requests.get('shot-1')('image-1');
    await nextTick();
    assert.deepEqual(completed, [['shot-1', 'image-1']]);
    assert.ok(requests.has('shot-2'));
    requests.get('shot-0')('image-0');
    requests.get('shot-2')('image-2');
    await nextTick();
    assert.deepEqual(completed, [['shot-1', 'image-1'], ['shot-0', 'image-0'], ['shot-2', 'image-2']]);
});

const storageFixture = await fixture(`
    export { addressedStorage } from './src/plugins/native/addressed-storage';
    export { setStoryBusy } from './story-port';
    export { enqueuePersistentOperation } from '../../store/persistence';
`, {
    './story-port': `
        let busy = false;
        const listeners = new Set();
        export const setStoryBusy = (value, notify = true) => { busy = value; if (notify) for (const listener of listeners) listener(); };
        export const nativeStoryBusy = () => busy;
        export const liveStory = () => ({ ref: { chatId: 'story' } });
        export const watchStory = listener => { listeners.add(listener); return () => listeners.delete(listener); };
        export const settled = () => true;
        export const messageRef = () => ({ messageId: 'reply', swipeId: 'one', revision: 'current' });
        export const sameMessageRef = (left, right) => left.revision === right.revision;
    `,
    './transactions': `
        import { PluginApiError } from './src/plugins/native/errors';
        import { nativeStoryBusy } from './story-port';
        const chat = { messages: [{ id: 'reply', swipes: ['Scene'], activeSwipeIndex: 0, swipeIds: ['one'] }] };
        export async function editStory(route, access, build) {
            if (nativeStoryBusy()) throw new PluginApiError('STORY_BUSY', 'story is settling');
            const output = await build(chat);
            access.check();
            return output.result;
        }
    `,
    './story-data': `export const readChat = async () => {}; export const resolveRoute = async chat => ({ path: chat.messages, active: true });`,
    './catalog': `export const readPluginBucket = async () => ({ version: 0, values: {} });`,
    '../../store/persistence': `
        let pending = Promise.resolve();
        export function enqueuePersistentOperation(run) {
            const task = pending.then(run);
            pending = task.catch(() => {});
            return task;
        }
    `,
});

test('background reply mark waits for settlement without blocking storage or retrying cancelled jobs', async t => {
    const { addressedStorage, setStoryBusy, enqueuePersistentOperation } = storageFixture;
    const events = new EventTarget();
    t.mock.method(events, 'removeEventListener');
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: events });
    t.after(() => {
        setStoryBusy(false);
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else delete globalThis.window;
    });
    const input = { route: { chatId: 'story', routeId: 'one' }, reply: { messageId: 'reply', swipeId: 'one', revision: 'current' },
        expectedVersion: 0, patch: { set: { status: 'developing' } } };
    const patch = (waitForIdle, signal = new AbortController().signal, args = input) =>
        addressedStorage({ manifest: { id: 'lumina' } }, 'patchAt', args, () => {}, () => {}, signal, waitForIdle);
    setStoryBusy(true);
    await assert.rejects(patch(false), { code: 'STORY_BUSY' });
    let written = false;
    const background = patch(true).then(result => { written = true; return result; });
    await enqueuePersistentOperation(async () => {});
    assert.equal(written, false);
    setStoryBusy(false, false);
    events.dispatchEvent(new Event('tipsy-branch-operations-idle'));
    assert.deepEqual(await background, { version: 1, values: { status: 'developing' } });

    setStoryBusy(true);
    const cancelled = new AbortController();
    const waiting = assert.rejects(patch(true, cancelled.signal), { name: 'AbortError' });
    await enqueuePersistentOperation(async () => {});
    cancelled.abort();
    await waiting;
    assert.equal(events.removeEventListener.mock.callCount(), 4);
    setStoryBusy(false);
    await assert.rejects(patch(true, undefined, { ...input, reply: { ...input.reply, revision: 'stale' } }), { code: 'STALE_REPLY' });
});

const {projectMedia,resolveActiveStage,currentMediaTake}=await fixture(`export {projectMedia,resolveActiveStage,currentMediaTake} from './src/plugins/native/reply-media'`,{
    './catalog':`export const activePlugins=()=>[{manifest:{id:'lumina',storageVersion:1,commands:[{id:'bind-reference',location:'message',role:'assistant',replyMediaLabel:'外观锚定'}]},fingerprint:'fp',digest:'dg',grants:['media.manage','ui.surface','ui.stage','ui.panel'],settings:{}}]`,
    './host':`export const invokeNativePlugin=async()=>{}`
});
test('resolveActiveStage carries stage cues forward across unillustrated floors and reverts on scroll-up',()=>{
    const id=crypto.randomUUID();
    const makeNode=(floor,cue)=>({id:`m${floor}`,floor,role:'assistant',content:'...',swipes:['...'],activeSwipeIndex:0,swipeIds:[`s${floor}`],nativePluginReplies:{[`s${floor}`]:{lumina:{owner:'fp',schemaVersion:1,version:1,values:{replyMedia:[{slotId:'shot-0',status:'ready',label:'scene'}],...(cue&&{stage:{revision:`r${floor}`,backdropMediaId:cue}})}}}}});
    const nodes=[makeNode(0,undefined),makeNode(1,id),makeNode(2,undefined),makeNode(3,undefined)];
    assert.equal(resolveActiveStage(nodes,0),undefined);
    assert.equal(resolveActiveStage(nodes,1)?.cue?.backdropMediaId,id);
    assert.equal(resolveActiveStage(nodes,3)?.cue?.backdropMediaId,id);
});

test('Lumina deletes failed placeholders without a take, preserving siblings and independently referenced stage images', async t => {
    const id='dev.tipsy-isle.lumina-director';
    const api=await fixture(`export * from './src/plugins/native/reply-media';export {installNativeStoryPort} from './src/plugins/native/story-port'`,{
        './catalog':`export const activePlugins=()=>[{manifest:{id:'${id}'},fingerprint:'fp',digest:'dg',grants:['media.manage','ui.surface','ui.stage']}]`,
        './host':`export const invokeNativePlugin=async()=>{throw Error('unexpected plugin call')}`,
        './confirm-film-removal':`export const confirmFilmRemoval=async()=>window.confirm()`
    });
    const mediaId=crypto.randomUUID();
    const take={id:mediaId,createdAt:1};
    const failed={slotId:'bad',status:'failed',label:'失败'};
    const ready=slotId=>({slotId,status:'ready',label:'插图',takes:[take]});
    let bucket={owner:'fp',schemaVersion:1,version:1,values:{replyMedia:[failed,ready('one'),ready('two')],stage:{revision:'r',backdropMediaId:mediaId},other:'keep'}};
    const original=bucket;
    const node={id:'msg',floor:1,role:'assistant',content:'原文',swipes:['原文'],activeSwipeIndex:0,swipeIds:['swipe']};
    const current=()=>({...node,nativePluginReplies:{swipe:{[id]:bucket}}});
    const view=()=>({ref:{chatId:'chat',routeId:'route',revision:'r'},path:[current()],busy:false});
    let denySave=false;
    api.installNativeStoryPort({current:view,commit:async input=>{input.check();assert.equal(input.reply.before,bucket);if(denySave)throw Error('save failed');bucket=input.reply.after;}});
    const old=globalThis.window; let confirmed=false;
    globalThis.window={confirm:()=>confirmed};t.after(()=>{if(old===undefined)delete globalThis.window;else globalThis.window=old;});
    const remove=slotId=>api.dispatchMediaAction(api.projectMedia(current()).find(slot=>slot.item.slotId===slotId),'delete');
    await remove('bad');assert.equal(bucket,original);
    confirmed=true; denySave=true;await assert.rejects(remove('bad'),/save failed/);assert.equal(bucket,original);
    denySave=false;await remove('bad');assert.deepEqual(bucket.values.replyMedia.map(x=>x.slotId),['one','two']);
    await remove('one');assert.equal(bucket.values.stage.backdropMediaId,mediaId);
    await remove('two');assert.deepEqual(bucket.values,{other:'keep',replyMedia:[]});assert.equal(original.values.replyMedia.length,3);
});
test('projectMedia sanitizes oversized prompts/labels instead of dropping finished illustrations',()=>{
    const id=crypto.randomUUID();
    const node={id:'m-long',floor:1,role:'assistant',content:'story',swipes:['story'],activeSwipeIndex:0,swipeIds:['s-long'],nativePluginReplies:{'s-long':{lumina:{owner:'fp',schemaVersion:1,version:1,values:{replyMedia:[{slotId:'shot-0',status:'ready',label:'景'.repeat(200),subtitle:'注'.repeat(160),takes:[{id,seed:42.5,prompt:'p'.repeat(4800),createdAt:1000}],activeTake:0},{slotId:'bad slot!',status:'ready',label:'ignored'}]}}}}};
    const projected=projectMedia(node);
    assert.equal(projected.length,1);
    assert.equal(projected[0].item.slotId,'shot-0');
    assert.equal(projected[0].item.label.length,160);
    assert.equal(projected[0].item.subtitle?.length,120);
    assert.equal(projected[0].item.takes?.[0]?.prompt?.length,4000);
    assert.equal(projected[0].item.takes?.[0]?.seed,42);
});

test('scene stacks reserve only current queued frames and never turn retakes or distant paragraphs into siblings', async()=>{
    const pluginId='dev.tipsy-isle.lumina-director';
    const api=await fixture(`export {projectMedia} from './src/plugins/native/reply-media';export {messageRef} from './src/plugins/native/story-port'`,{
        './catalog':`export const activePlugins=()=>[{manifest:{id:'${pluginId}'},fingerprint:'fp',grants:['media.manage','ui.surface']}]`,
        './host':`export const invokeNativePlugin=async()=>{}`
    });
    const node={id:'msg',floor:1,role:'assistant',content:'原文',swipes:['原文','改写'],activeSwipeIndex:0,swipeIds:['first','second']};
    const {revision}=api.messageRef(node);
    const frames=[0,1,2,3].map(index=>({index,paragraph:2,anchor:`第 ${index} 镜`,state:index===3?'standby':'queued',request:{},group:index<2?'s1':undefined,sceneGroup:'continuity'}));
    const takes=[1,2].map(createdAt=>({id:crypto.randomUUID(),createdAt}));
    node.luminaDirections={first:{owner:'fp',plan:{revision,frames}}};
    node.nativePluginReplies={first:{[pluginId]:{owner:'fp',values:{replyMedia:[{slotId:'inline-1',label:'第二镜',status:'ready',revision,takes,anchor:{kind:'paragraph',index:2}}]}}}};
    const rows=api.projectMedia(node);
    assert.deepEqual(rows.map(row=>[row.item.slotId,!!row.waiting]),[['inline-0',true],['inline-1',false],['inline-2',true]]);
    assert.equal(rows[1].item.takes.length,2);assert.ok(rows[0].sceneGroup);assert.equal(rows[0].sceneGroup,rows[1].sceneGroup);assert.equal(rows[2].sceneGroup,undefined);
    for(const frame of frames)delete frame.group;
    assert.ok(api.projectMedia(node).every(row=>row.sceneGroup===undefined));
    assert.deepEqual(api.projectMedia({...node,activeSwipeIndex:1,content:'改写'}),[]);
    node.luminaDirections.first.plan.revision='old';assert.equal(api.projectMedia(node).length,1);
});

test('public media groups keep plugin order, isolate owners and exclude bookmarks and stale revisions', async()=>{
    const api=await fixture(`export {projectMedia} from './src/plugins/native/reply-media'; export {photoGroups} from './src/plugins/native/photo-stack'; export {latentPreviewSchema} from './src/plugins/native/reply-media-schema'`,{
        './catalog':`export const activePlugins=()=>['one','two'].map(id=>({manifest:{id},fingerprint:'fp',grants:['media.manage','ui.surface']}))`,
        './host':`export const invokeNativePlugin=async()=>{}`
    });
    const base={status:'ready',label:'photo',group:' scene ',anchor:{kind:'paragraph',index:0},aspectRatio:'3:2'};
    assert.equal(api.latentPreviewSchema.parse({...base,slotId:'preview'}).group,'scene');
    const items=[{...base,slotId:'shot-7'},{...base,slotId:'shot-2'},{...base,slotId:'bookmark',presentation:'bookmark'},{...base,slotId:'old',revision:'old'},{...base,slotId:'solo',group:' '}];
    const bucket={owner:'fp',values:{replyMedia:items}};
    const node={id:'msg',content:'text',floor:1,role:'assistant',activeSwipeIndex:0,swipes:['text'],swipeIds:['s'],nativePluginReplies:{s:{one:bucket,two:bucket}}};
    const groups=api.photoGroups(api.projectMedia(node));
    assert.deepEqual(groups.map(group=>group.map(slot=>slot.item.slotId)),Array(2).fill([['shot-7','shot-2'],['bookmark'],['old'],['solo']]).flat());
    assert.notEqual(groups[0][0].sceneGroup,groups[4][0].sceneGroup);
    for (const [slot] of groups.filter(group=>group.length===1)) assert.equal(slot.sceneGroup,undefined);
});

test('image RPCs check job and resource grants; sharing pixels does not share the prompt receipt', async()=>{
    const api=await fixture(`export {callPlatform} from './src/plugins/native/platform-api'`,{
        '../../core/platform-bridge':`export const detectRuntimeFlavor=async()=>'browser-offline'`,
        './catalog':`export const activePlugins=()=>[], assertPluginActive=()=>{}`,
        './asset-data':`export const assetGrant=()=>'', assetRead=()=>{}`,
        './media-ref':`export const resolveReference=async(owner,ref)=>new Blob([owner==='example:fp' ? 'ok' : ''],{type:'image/png'})`,
        './background-store':`export const requestResult=async value=>value,transactionDone=async()=>{},backgroundDb=async()=>({transaction:()=>({objectStore:store=>({get:id=>store==='media'?{owner:'example:fp',readers:['reader:fp']}:{model:'test',sections:[{label:'positive',text:'portrait'}]}})})})`,
        './background-media':`export const backgroundMediaRpc=()=>{throw Error('unexpected background queue access')}`,
        ...Object.fromEntries(['./events','./story-data','./addressed-storage','./transactions','../../store/workspace-store','./index-client','./connections','./tasks','./reclaim'].map(name=>[name,'export {};']))
    });
    const read=(method,args,mode,grants,id='example')=>api.callPlatform(method,args,{
        plugin:{manifest:{id},fingerprint:'fp',grants},pkg:{},mode,signal:new AbortController().signal,
        permit:grant=>assert.ok(grants.includes(grant),`missing ${grant}`)
    });
    const method='models.checkImageReference', ref={source:'media',id:'sample'}, grants=['jobs.run','models.use','media.manage'];
    assert.equal(await read(method,ref,'job',grants),true);
    await assert.rejects(read(method,ref,'command',grants),{code:'PERMISSION_DENIED'});
    for (const grant of grants) await assert.rejects(read(method,ref,'job',grants.filter(value=>value!==grant)),new RegExp(`missing ${grant}`));
    await assert.rejects(read(method,{source:'character.avatar',characterId:'card'},'job',grants),/missing assets.read/);
    const mediaId=crypto.randomUUID();
    assert.equal((await read('media.imagePrompt',mediaId,'command',['media.manage'])).sections[0].text,'portrait');
    assert.equal(await read('media.imagePrompt',mediaId,'command',['media.manage'],'reader'),null);
    await assert.rejects(read('media.imagePrompt',mediaId,'command',[]),/missing media.manage/);
});
test('projectMedia retains settled replyMedia even after post-generation author edits change node content revision',()=>{
    const id=crypto.randomUUID();
    const node={id:'m-post-edit',floor:2,role:'assistant',content:'作者脚本清理后的正文',swipes:['作者脚本清理后的正文'],activeSwipeIndex:0,swipeIds:['s-post'],nativePluginReplies:{'s-post':{lumina:{owner:'fp',schemaVersion:1,version:1,values:{replyMedia:[{slotId:'shot-0',revision:'old-hash:123',status:'ready',label:'夏日廊下',takes:[{id,createdAt:1}],activeTake:0}]}}}}};
    const projected=projectMedia(node);
    assert.equal(projected.length,1);
    assert.equal(projected[0].item.label,'夏日廊下');
});

test('old ready illustrations gain the reference command for their exact active take', () => {
    const media = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const slots = [
        { slotId: 'shot-0', status: 'ready', label: '先前镜头', takes: [{ id: media[0], createdAt: 1 }] },
        { slotId: 'shot-1', status: 'ready', label: '当前镜头', takes: media.slice(1).map(id => ({ id, createdAt: 2 })), activeTake: 1 },
        { slotId: 'shot-2', status: 'developing', label: '显影中' },
    ];
    const node = { id: 'm', floor: 2, role: 'assistant', content: '剧情', swipes: ['剧情'], activeSwipeIndex: 0, swipeIds: ['s'],
        nativePluginReplies: { s: { lumina: { owner: 'fp', values: { replyMedia: slots } } } } };
    const projected = projectMedia(node);
    assert.deepEqual(projected.slice(0, 2).map(({ item }) => [item.slotId, currentMediaTake(item).id, item.actions[0].commandId]), [
        ['shot-0', media[0], 'bind-reference'], ['shot-1', media[2], 'bind-reference'],
    ]);
    assert.equal(projected[2].item.actions, undefined);
    assert.equal(slots[1].actions, undefined);
});
