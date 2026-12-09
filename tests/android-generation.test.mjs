import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/store/workspace/android-draft.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [{ name: 'workspace', setup(plugin) {
        plugin.onResolve({filter: /^\.\/(state|storage)$/}, args => args.importer.endsWith('android-draft.ts') ? {path:args.path, namespace:'draft-test'} : undefined);
        plugin.onLoad({filter: /.*/, namespace:'draft-test'}, args => ({contents:args.path === './storage' ? 'export const persistWorkspaceNow=async()=>{globalThis.draftSaves++}' : 'export const workspaceStore={getState:()=>globalThis.draftState,setState:update=>update(globalThis.draftState)}'}));
    } }] });
const { recoverAndroidDraft, draftReceiver, clearAndroidDraft } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const transport = await build({entryPoints:['src/core/android-generation.ts'],bundle:true,platform:'node',format:'esm',write:false});
const {holdGeneration, bufferedModelFetch} = await import(`data:text/javascript;base64,${Buffer.from(transport.outputFiles[0].contents).toString('base64')}`);

function android(t, invoke) {
    const oldWindow = globalThis.window, navigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    globalThis.window = {__TAURI_INTERNALS__:{invoke}};
    Object.defineProperty(globalThis, 'navigator', {configurable:true,value:{userAgent:'Android'}});
    t.after(() => { if (oldWindow) globalThis.window=oldWindow; else delete globalThis.window; if (navigator) Object.defineProperty(globalThis,'navigator',navigator); else delete globalThis.navigator; });
}

test('restores only the matching incomplete reply, suppresses private trailer and never resubmits', async t => {
    const body = new TextEncoder().encode(`data: ${JSON.stringify({choices:[{delta:{content:'正文\n<tipsy-lumina v="2" turn="turn">{"shots":['}}]})}\n\n`);
    const draft = {chat:'a',message:'m',source:'openai',stream:true,id:crypto.randomUUID(),mime:'text/event-stream',envelope:{tag:'tipsy-lumina',turn:'turn',version:2}};
    let journal = null;
    const reads = [];
    android(t, async (cmd,args) => {
        if (cmd==='tipsy_kv_get') return journal;
        if (cmd==='tipsy_kv_set_many') {journal=args.values.android_reply_draft_v1; return;}
        assert.equal(cmd,'tipsy_stream_draft');
        if (args.action==='read') {reads.push(args.offset);return body.slice(args.offset,args.offset+23).buffer;}
        assert.equal(args.action,'release');
    });
    globalThis.draftSaves=0;
    const node = {id:'m',content:'',swipes:[''],activeSwipeIndex:0,extra:{tipsy_generation_incomplete:true}};
    globalThis.draftState={activeChatId:'a',messages:[node]};
    assert.equal(await draftReceiver(draft)(draft.id),true);
    assert.equal(journal.message,'m');
    await clearAndroidDraft('other'); assert.ok(journal);
    await recoverAndroidDraft();
    assert.equal(node.content,'正文'); assert.equal(node.swipes[0],'正文'); assert.equal(node.extra.tipsy_generation_terminal.phase,'error');
    assert.equal(journal,null); assert.ok(reads.length>2); assert.equal(globalThis.draftSaves,2);
    journal={...draft,chat:'wrong'}; const count=reads.length;
    await recoverAndroidDraft(); assert.equal(reads.length,count);
    delete globalThis.draftState; delete globalThis.draftSaves;
});

test('overlapping story and image leases end separately and a rejected lease does not break generation', async t => {
    const calls=[];
    android(t,async (cmd,{action,key})=>{assert.equal(cmd,'tipsy_generation_control');calls.push([action,key]);if(calls.length===5)throw Error('denied');});
    const story=holdGeneration('story'), image=holdGeneration('image'); await story(); await image(); await holdGeneration('story')();
    assert.deepEqual(calls.map(([action])=>action),['story','image','end','end','story']);
    assert.notEqual(calls[0][1],calls[1][1]);assert.equal(calls[0][1],calls[2][1]);assert.equal(calls[1][1],calls[3][1]);
});

test('story progress coalesces stream deltas per lease and release discards late updates',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const calls=[];android(t,async (_cmd,args)=>{calls.push(args)});
    const story=holdGeneration('story'), cancelled=holdGeneration('story');
    story.progress(10);story.progress(1234.1);cancelled.progress(88);await cancelled();
    t.mock.timers.tick(1499);assert.equal(calls.some(call=>call.action==='progress'),false);
    t.mock.timers.tick(1);await Promise.resolve();
    assert.deepEqual(calls.filter(call=>call.action==='progress'),[{action:'progress',key:calls[0].key,value:1235}]);
    story.progress(9999);await story();story.progress(10000);t.mock.timers.tick(1800);await Promise.resolve();
    assert.equal(calls.filter(call=>call.action==='progress').length,1);
});

test('buffered image edits preserve multipart bytes and MIME boundary without resubmitting',async t=>{
    let posts=0, closed=0;const output=new Uint8Array([8,9,10]);
    android(t,async(cmd,args)=>{
        if(cmd==='tipsy_stream_start'){
            posts++;assert.equal(args.follow,false);
            const form=await new Response(Buffer.from(args.multipart,'base64'),{headers:args.headers}).formData();
            assert.equal(form.get('prompt'),'hello');assert.deepEqual(new Uint8Array(await form.get('image[]').arrayBuffer()),new Uint8Array([0,255]));
            return {status:200,mime:'image/png'};
        }
        if(cmd==='tipsy_stream_read')return output.slice(args.offset,args.offset+2).buffer;
        assert.equal(cmd,'tipsy_stream_close');closed++;
    });
    const form=new FormData();form.append('prompt','hello');form.append('image[]',new Blob([new Uint8Array([0,255])]),'ref.png');
    const response=await bufferedModelFetch('https://example.invalid/images/edits',{method:'POST',body:form,redirect:'error'});
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()),output);assert.equal(posts,1);assert.equal(closed,1);
});
