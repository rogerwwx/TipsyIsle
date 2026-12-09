import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const stubs = {
    '@tauri-apps/api/core': ['invoke'], '@tauri-apps/api/event': ['listen'],
    '../../core/android-generation': ['androidGenerationAvailable'], '../../core/native-runtime': ['isLocalNetworkAddress','requireLocalNetwork'],
    '../../core/diagnostics': ['recordDiagnostic'], './addressed-storage': ['addressedStorage'],
    './catalog': ['activePlugins','assertPluginActive','initializeNativePlugins','loadPluginPackage','nativePluginStore'],
    './connections': ['authorizedConnection'], './image-adapter': ['generateImage'],
    './media': ['loadMedia','mediaIdentity','saveMedia','transcodeToWebP'],
    './story-port': ['messageRef','nativeStoryBusy','sameMessageRef','settled','watchStory'], './story-data': ['readChat','resolveRoute'],
    './host': ['invokeNativePlugin'],
};
const bundle=await build({entryPoints:['src/plugins/native/background-media.ts'],bundle:true,format:'esm',platform:'node',write:false,
    plugins:[{name:'host-mocks',setup(plugin){
        plugin.onResolve({filter:/.*/},args=>/[\\/]background-media\.ts$/.test(args.importer) && Object.hasOwn(stubs,args.path)?{path:args.path,namespace:'stubs'}:undefined);
        plugin.onLoad({filter:/.*/,namespace:'stubs'},args=>({contents:stubs[args.path].map(name=>name==='nativePluginStore'
            ?'export const nativePluginStore={subscribe(){}};':`export const ${name}=(...args)=>globalThis.mediaHostTest.${name}(...args);`).join('\n')}));
    }}]});
const {syncBackgroundMedia,backgroundMediaRpc}=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

const route={chatId:'chat',routeId:'route'};
const reply={messageId:'message',swipeId:'swipe',revision:'revision'};
const plugin={manifest:{id:'test-plugin'},fingerprint:'publisher',access:{connections:['connection']},grants:['story.history','storage.reply','media.manage','ui.surface']};
const slot={slotId:'first',label:'first',group:'scene'};
const owner='test-plugin:publisher';
const connection={id:'connection',model:'image',baseUrl:'https://example.invalid'};
const node={...reply,role:'assistant'};
const setup=(t,overrides)=>{
    const previous=globalThis.document;
    globalThis.document={hidden:false};
    globalThis.mediaHostTest={androidGenerationAvailable:()=>true,assertPluginActive:()=>{},activePlugins:()=>[plugin],initializeNativePlugins:async()=>{},loadPluginPackage:async()=>({}),mediaIdentity:()=>owner,
        isLocalNetworkAddress:()=>false,authorizedConnection:async()=>connection,readChat:async()=>({}),resolveRoute:async()=>({path:[node]}),sameMessageRef:(first,second)=>first.revision===second.revision,settled:()=>true,messageRef:()=>reply,
        ...overrides};
    t.after(()=>{globalThis.document=previous;delete globalThis.mediaHostTest;});
};
test('Android stages bounded multipart packets and submitting an existing job does not stage or charge again',async t=>{
    const files=new Map(),jobs=new Map();let submissions=0;
    setup(t,{
        generateImage:async()=>{
            const body=new FormData();body.append('image[]',new Blob([new Uint8Array(300_000).fill(42)],{type:'image/png'}),'reference.png');
            return {url:'https://example.invalid/images/edits',approvedOrigin:'https://example.invalid',headers:{},output:'openai',receipt:{},body,preservePng:true};
        },
        invoke:async(command,args)=>{
            if(command==='tipsy_media_manifest')return jobs.has(args.id)?[jobs.get(args.id)]:[];
            if(command==='tipsy_media_stage'){
                const parts=files.get(args.id)??[];
                const part=Buffer.from(args.packet,'base64');
                assert.equal(args.offset,parts.reduce((size,value)=>size+value.length,0));
                assert.ok(part.length<=256*1024);parts.push(part);files.set(args.id,parts);return;
            }
            assert.equal(command,'tipsy_media_submit');submissions++;
            for(const job of args.jobs){
                const body=await new Response(Buffer.concat(files.get(job.body)),{headers:job.headers}).formData();
                assert.equal((await body.get('image[]').bytes()).at(-1),42);
                jobs.set(job.id,{id:job.id,phase:'queued',binding:job.binding});
            }
        },
    });
    const submit=()=>backgroundMediaRpc(plugin,{},'submit',{jobs:[{jobId:'first',request:{kind:'image',connection:'connection',prompt:'paint'},route,reply,slot}]},new AbortController().signal,()=>{});
    assert.deepEqual(await submit(),await submit());
    assert.equal(submissions,1);
    assert.equal(files.size,1);
    assert.equal([...files.values()][0].length,2);
});

test('foreground imports an unseeded image once and safely replays after an acknowledgement failure',async t=>{
    const image=new Uint8Array(262_147).fill(7);
    const entry={id:'a'.repeat(64),phase:'ready',mime:'image/png',seed:null,binding:{owner,connection:'connection',route,reply,slot,preservePng:true,receipt:{},prompt:'paint',createdAt:1}};
    let stored=null,bucket={version:0,values:{}},reads=0,saves=0,acknowledgements=0,diagnostics=0;
    setup(t,{
        recordDiagnostic:()=>{diagnostics++;},
        loadMedia:async()=>{if(!stored)throw Error('missing');return stored;},
        saveMedia:async(_owner,_name,blob,_signal,_receipt,id)=>{assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),image);saves++;stored={handle:{id},blob};},
        addressedStorage:async(_pkg,operation,args)=>{
            if(operation==='readAt')return structuredClone(bucket);
            assert.equal(args.expectedVersion,bucket.version);
            bucket={version:bucket.version+1,values:JSON.parse(JSON.stringify(args.patch.set))};
            assert.deepEqual(args.patch.set,bucket.values);return bucket;
        },
        invoke:async(command,args)=>{
            if(command==='tipsy_media_manifest')return [entry];
            if(command==='tipsy_media_result'){
                reads++;const part=image.slice(args.offset,args.offset+256*1024);
                return args.offset?Array.from(part):part.buffer;
            }
            assert.equal(command,'tipsy_media_control');assert.equal(args.action,'ack');
            if(++acknowledgements===1)throw Error('lost acknowledgement');
        },
    });
    await syncBackgroundMedia();
    await syncBackgroundMedia();
    assert.equal(saves,1);assert.equal(reads,2);assert.equal(acknowledgements,2);assert.equal(diagnostics,1);
    assert.equal(bucket.values.replyMedia[0].takes.length,1);
    assert.equal(bucket.values.replyMedia[0].group,'scene');
    assert.ok(!Object.hasOwn(bucket.values.replyMedia[0].takes[0],'seed'));
});

test('accepts more than eight shots in one handoff and verifies the latest reply before paying',async t=>{
    const jobs=Array.from({length:9},(_,index)=>({jobId:`shot-${index}`,request:{kind:'image',connection:'connection',prompt:'paint'},route,reply,slot:{...slot,slotId:`shot-${index}`}}));
    let reads=0,stages=0,submissions=0,discarded=0,revised=false;
    setup(t,{
        resolveRoute:async()=>({path:[++reads===4 && revised?{...node,revision:'edited'}:node]}),messageRef:message=>message,
        generateImage:async()=>({url:'https://example.invalid/images/generations',approvedOrigin:'https://example.invalid',headers:{},output:'openai',receipt:{},body:'{}',preservePng:true}),
        invoke:async(command,args)=>{
            if(command==='tipsy_media_manifest')return [];
            if(command==='tipsy_media_stage'){stages++;return;}
            if(command==='tipsy_media_control'){assert.equal(args.action,'discard');discarded++;return;}
            assert.equal(command,'tipsy_media_submit');assert.equal(args.jobs.length,jobs.length);submissions++;
        },
    });
    const submit=()=>backgroundMediaRpc(plugin,{},'submit',{jobs},new AbortController().signal,()=>{});
    assert.equal((await submit()).jobs.length,9);assert.equal(submissions,1);assert.equal(reads,2);
    revised=true;
    await assert.rejects(submit(),{code:'STALE_REPLY'});
    assert.equal(stages,18);assert.equal(discarded,9);assert.equal(submissions,1);
});
