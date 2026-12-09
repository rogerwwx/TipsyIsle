import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { build } from 'esbuild';
import { countTokens } from 'gpt-tokenizer/encoding/cl100k_base';
import { rm } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { validateManifestRelationships } from '../packages/plugin-sdk/package-format.mjs';
import { runInNewContext } from 'node:vm';

const bundle = resolve(`node_modules/.tipsy-scene-test-${process.pid}.mjs`);
await build({ stdin: { contents: ['core/archive-request','core/archive-response','core/diagnostics','pipeline/archive-batch','plugins/native/guest-api','store/chat-tree','pipeline/volume-summary','pipeline/episodic-recall','core/recall-vectors','store/workspace/page-in','pipeline/temporal-ledger','pipeline/scene-arcs', 'pipeline/context-budget', 'pipeline/prompt-assembler', 'pipeline/template-runtime', 'core/model-profiles', 'core/platform-bridge', 'store/workspace/scene-memory', 'store/workspace/state', 'registry/schema-registry'].map(path => `export * from './src/${path}'`).join('\n'), resolveDir: process.cwd() },
    outfile: bundle, bundle: true, format: 'esm', platform: 'node', packages: 'external', plugins: [{name:'raw-fixtures',setup(builder) {
        builder.onResolve({filter:/\?raw$/}, args => ({path:args.path,namespace:'fixture'}));
        builder.onLoad({filter:/.*/,namespace:'fixture'}, () => ({contents:'export default ""'}));
    }}] });
after(() => rm(bundle, { force: true }));
const { historyPolicy, workingHistoryText, freezeScene, validArcs, arcMessage, watermarks, archiveNeeded, effectiveContextLimit, guardMessages, streamLlmCompletion,
    assemblePromptPipeline, TemplateRuntime, settingsPatchFromProfile, profileFromSettings, workspaceStore, schemaRegistryStore,
    prepare, activePath, archiveModelParameters, nextVolume, volumeMessage, validVolumes, recallDocuments, rankRecall, recallMessages, appendRecallTail, recallSimilarities, pageIn,
    archiveRequestDeadline, archiveSceneMemory, archiveActivity, cancelSceneArchive, archiveText, archiveBatch, parseArchiveResponse, diagnosticsStore, recordStoryBudget, sceneWaterLevel, scenePath, editSceneMemory, readLedgerPage, platformStorage, makeFact, extractChanges, ledgerMessages, applyFactChange } = await import(pathToFileURL(bundle));
const nodes = [...Array(7)].map((_, floor) => ({ floor, id: `m${floor}`, role: floor % 2 ? 'user' : 'assistant', speakerName: '岛民',
    content: `楼层${floor}：「潮水要涨了。」「明天再来。」`, swipes: ['原稿'], activeSwipeIndex: 0, swipeIds: [`候选${floor}`], parentId: floor ? `m${floor - 1}` : null }));
const scene = (rows, previous = null) => freezeScene({ toFloor: rows[1].floor + 1, storyTime: '抵达当晚', location: '码头', participants: ['岛民'], summary: '岛民在码头相约。{{user}}',
    verbatimQuotes: ['潮水要涨了。','明天再来。'].map((quote, index) => ({ speaker: '岛民', floor: rows[index].floor + 1, quote })) }, rows, 'A', previous);
const first = scene(nodes), second = scene(nodes.slice(2), first.id);
test('accepts one to three distinct verbatim quotes only from their covered floors',()=>{
    const quotes = [...first.verbatimQuotes,{speaker:'岛民',floor:1,quote:'楼层0'}];
    const freeze = list => freezeScene({...first,toFloor:2,storyTime:first.time.storyTime,verbatimQuotes:list},nodes,'A',null);
    for(const length of [1,2,3]) assert.equal(freeze(quotes.slice(0,length)).verbatimQuotes.length,length);
    for(const invalid of [[],[...quotes,quotes[0]],[quotes[0],quotes[0]],[{...quotes[2],floor:2}],[{...quotes[0],quote:'改写的台词'}],[{...quotes[0],floor:3}]]) assert.throws(()=>freeze(invalid),/未归档/);
});
const path = nodes.map((node, index) => ({ ...node, sceneArcs: index === 1 ? [first] : index === 3 ? [second] : [] }));
const input = messages => ({ messages, character: { id: 'c', name: '岛民', description: '', personality: '', scenario: '', mesExample: '', extensions: {}, tags: [] },
    preset: { id: 'p', name: 'p', rawData: {}, promptSlots: [{ identifier: 'main', role: 'system', content: '固定规则' }, { identifier: 'chatHistory', role: 'system' }] },
    userName: '访客', lorebooks: [], modelName: 'gpt-4o', tokenizer: 'estimate', maxContextTokens: 8192, maxResponseTokens: 64 });

test('connection cap survives profile switches and always bounds a large preset', () => {
    for (const limit of [32768, 65536]) {
        const profile = profileFromSettings('中转', { 'api.context_window': limit });
        assert.equal(effectiveContextLimit({ ...settingsPatchFromProfile(profile), 'sampler.context_max_tokens': 262144 }), limit);
    }
    assert.equal(effectiveContextLimit({}), 200_000);
    assert.equal(effectiveContextLimit({'api.context_window':''}), 200_000);
    assert.equal(effectiveContextLimit({ 'api.context_window': 65536, 'sampler.context_max_tokens': 8192 }), 8192);
});

test('high starts inclusively, low stops inclusively, no rolling rewrites in between', () => {
    const marks = watermarks();
    assert.deepEqual([749,750].map(used => archiveNeeded(used, 1000, marks, false)), [false,true]);
    assert.deepEqual([451,450].map(used => archiveNeeded(used, 1000, marks, true)), [true,false]);
    assert.throws(() => watermarks(45,75));
    assert.equal(freezeScene(null, nodes, 'A', null), undefined);
    assert.throws(() => scene(nodes.slice(-2)));
    assert.throws(() => scene(nodes.map(node => ({ ...node, content: '没有这些引文' }))));
});

test('only a continuous chain on this branch and exact swipe/text can be reused', () => {
    assert.deepEqual(validArcs('A',path), [first,second]);
    assert.deepEqual(validArcs('B',path), []);
    assert.deepEqual(validArcs('A',path.slice(0,3)), [first]);
    for (const change of [{content:'编辑过'}, {swipeIds:['重抽']}]) {
        assert.deepEqual(validArcs('A',path.map((node,index) => index === 2 ? {...node,...change} : node)), [first]);
        assert.deepEqual(validArcs('A',path.map((node,index) => index === 0 ? {...node,...change} : node)), []);
    }
    assert.deepEqual(validArcs('A',path.filter(node => node.id !== 'm0')), []);
});

test('real assembler appends literal frozen arcs after L0; later turns do not change the prefix', async () => {
    const assemble = async (messages, arcs) => (await assemblePromptPipeline({ ...input(messages), sceneMemory: { branchId: 'A', arcs },
        interceptedHistory: messages.map(node => ({ messageId: node.id, content: node.content, role: node.role, speakerName: node.speakerName })) })).messages;
    const initial = await assemble(path.slice(0,4), [first]);
    const next = await assemble(path, [first]);
    const more = await assemble(path, [first,second]);
    assert.deepEqual(initial.slice(0,2), next.slice(0,2));
    assert.deepEqual(initial.slice(0,2), more.slice(0,2));
    assert.deepEqual(more.slice(0,3).map(message => message.content), ['固定规则',arcMessage(first),arcMessage(second)]);
    assert.deepEqual(more.slice(3).map(message => message.sourceId), ['m4','m5','m6']);
});

test('final assembler guard accounts for a late author injection and preserves the latest user', async () => {
    const row = { ...input(path.slice(0,6).map(node => ({...node, content: node.id.repeat(32)}))), maxContextTokens: 600 };
    const runtime = new TemplateRuntime(row);
    runtime.generationDataReady = async messages => [...messages, { role:'system', content:'x'.repeat(240), tokens:0, sourceId:'late', sourceLabel:'late' }];
    const result = await assemblePromptPipeline(row, runtime);
    assert.ok(result.droppedHistoryCount > 0);
    assert.ok(!result.messages.some(message => message.sourceId === 'm0'));
    assert.ok(result.messages.some(message => message.sourceId === 'm5'));
    assert.deepEqual(guardMessages(result.messages, { limit:600, response:64 }, text => Buffer.byteLength(text)).dropped, 0);
});

test('story history and ledger share the markup policy: keep two raw floors, preserve visible status, allow opt-out',async t=>{
    const previous=workspaceStore.getState(), config=schemaRegistryStore.getState();
    t.after(()=>{workspaceStore.setState(previous);schemaRegistryStore.setState(config);});
    const markup='<style>.old{color:red}</style><script>drawPanel()</script><svg><path d="M42"/></svg><div class="fancy" style="color:red">次日 07:30 · 码头 · HP 32</div>';
    const rows=nodes.slice(0,5).map((node,index)=>({...node,content:`剧情${index}${markup}<now_plot>约定</now_plot>`}));
    workspaceStore.setState({messages:rows,activeChatId:'markup',activeLeafId:rows.at(-1).id});
    for(const enabled of [true,false]){
        schemaRegistryStore.setState({values:{...config.values,'sampler.tokenizer':'estimate','memory.compact_history_markup':enabled}});
        const assembled=await assemblePromptPipeline({...input(rows),historyPolicy:{markup:enabled,hidden:[]}});
        const history=assembled.messages.filter(message=>rows.some(node=>node.id===message.sourceId));
        assert.equal(history.length,rows.length);
        for(const [index,message] of history.entries()){
            if(enabled&&index<3){assert.doesNotMatch(message.content,/style|script|svg|class=|drawPanel|M42/);assert.match(message.content,/次日 07:30 · 码头 · HP 32/);assert.match(message.content,/<now_plot>约定<\/now_plot>/);}
            else assert.equal(message.content,rows[index].content);
        }
        const level=await sceneWaterLevel();assert.equal(level.workingTokens,history.reduce((sum,message)=>sum+message.tokens+8,0));
        assert.ok(level.workingTokens>level.backlog);assert.ok(rows.every(node=>node.content.includes(markup)));
    }
});

test('old-floor optimizer only removes closed exact-name blocks; custom names are literal and toggles independent',()=>{
    const defaults=historyPolicy({},'card');
    const keep='  <quest hidden data-key="A">证据 &amp; 承诺</quest>\n\n\n';
    assert.equal(workingHistoryText(keep,8,defaults),keep);
    const blocks='<DRAFT note=">">一<draft>二</draft></DRAFT><think>甲</think><thought>乙</thought><thinking>丙</thinking><UpdateVariable><json_patch>变化</json_patch></UpdateVariable><update>新值</update>';
    for(const depth of [0,1])assert.equal(workingHistoryText(keep+blocks,depth,defaults),keep+blocks);
    assert.equal(workingHistoryText(keep+blocks,2,defaults),keep);
    for(const bad of ['<draft>未闭合，后面是剧情','<draft><update>交错</draft></update>','<drafting>真正的故事</drafting>'])assert.equal(workingHistoryText(bad,2,defaults),bad);
    const custom=historyPolicy({'memory.hide_history_patches':false,'memory.history_hidden_tags':' CoT，scratchpad, .*, bad(x)'},'card');
    assert.equal(workingHistoryText('<cot>a</cot><ScratchPad>b</ScratchPad><update>保留</update><quest>正文</quest>',2,custom),'<update>保留</update><quest>正文</quest>');
    assert.equal(workingHistoryText('<draft>保留</draft><json_patch>旧值</json_patch>',2,historyPolicy({'memory.hide_history_drafts':false},'card')),'<draft>保留</draft>');
    assert.match(workingHistoryText('<div>日期</div>'+keep,2,defaults),/<quest hidden data-key="A">/);
});

test('ledger measures sending regex then host cleanup; recent floors, per-card bypass and rule edits use send semantics',async t=>{
    const previous=workspaceStore.getState(), config=schemaRegistryStore.getState();
    t.after(()=>{workspaceStore.setState(previous);schemaRegistryStore.setState(config);});
    const rows=nodes.slice(0,5).map(node=>({...node,content:'对白 PRIVATE FORMAT <plot>剧情</plot><json_patch>旧补丁</json_patch>'}));
    const rule=(id,findRegex,replaceString,extra={})=>({id,scriptName:id,findRegex,replaceString,placement:['prompt'],promptOnly:true,...extra});
    const character={...input(rows).character,regexScripts:[rule('秘密','PRIVATE',''),rule('格式','FORMAT','<draft>正则新生成的草稿</draft>',{minDepth:2}),rule('显示','对白','屏幕',{promptOnly:false,markdownOnly:true})]};
    workspaceStore.setState({messages:rows,activeChatId:'regex-history',activeLeafId:rows.at(-1).id,activeCharacterId:character.id,storyCharacter:character});
    for(const bypass of [false,true]){
        const settings={...config.values,'sampler.tokenizer':'estimate','memory.history_bypass_cards':bypass?[character.id]:[]};
        schemaRegistryStore.setState({values:settings});
        const result=await assemblePromptPipeline({...input(rows),character,historyPolicy:historyPolicy(settings,character.id)});
        const history=result.messages.filter(message=>rows.some(node=>node.id===message.sourceId));
        assert.equal(history.length,5);
        for(const [index,message] of history.entries()){
            assert.doesNotMatch(message.content,/PRIVATE|屏幕/);assert.match(message.content,/<plot>剧情<\/plot>/);
            assert.equal(message.content.includes('旧补丁'),bypass||index>=3);assert.equal(message.content.includes('正则新生成的草稿'),bypass&&index<3);
        }
        const expected=history.reduce((sum,message)=>sum+message.tokens+8,0);
        assert.equal((await sceneWaterLevel()).workingTokens,expected);assert.equal((await sceneWaterLevel()).used,expected);
    }
    const before=(await sceneWaterLevel()).workingTokens;
    workspaceStore.setState({storyCharacter:{...character,regexScripts:[rule('整楼替换','/.+/g','短')]}});
    assert.ok((await sceneWaterLevel()).workingTokens<before);assert.ok(rows.every(node=>node.content.includes('PRIVATE')));
});

test('transport rejects a late oversized tool schema before any network call', async t => {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls++; throw Error('unexpected transport'); });
    await assert.rejects(streamLlmCompletion({model:'relay', source:'openai', baseUrl:'https://example.invalid', apiKey:'',
        parameters:{max_tokens:64,tools:[{description:'x'.repeat(600)}]}, messages:[{role:'user',content:'keep me'}],
        contextBudget:{limit:512,response:1,tokenizer:'estimate'}, onToken(){} }), /未发送请求/);
    assert.equal(calls,0);
});

test('background worker freezes whole scenes down to low water and discards an edited in-flight snapshot', async t => {
    const before = workspaceStore.getState(), settings = schemaRegistryStore.getState();
    t.after(() => { workspaceStore.setState(before); schemaRegistryStore.setState(settings); });
    const messages = nodes.map(node => ({ ...node, content: node.content + 'a'.repeat(1000), parentSwipeId: nodes[node.floor - 1]?.swipeIds[0] }));
    workspaceStore.setState({ messages, activeChatId:'archive-test', activeLeafId: messages.at(-1).id });
    const summaryProfile = profileFromSettings('摘要',{'api.context_window':32768,'api.model':'relay','api.custom_url':'https://example.invalid'});
    schemaRegistryStore.setState({ values:{ ...settings.values, 'memory.auto':true, 'memory.profile':summaryProfile.id,'api.connection_profiles':JSON.stringify([summaryProfile]),'api.model':'relay','api.custom_url':'https://example.invalid',
        'api.context_window':3000,'sampler.max_tokens':64,'sampler.tokenizer':'estimate' } });
    t.mock.method(platformStorage, 'saveSnapshots', async () => {});
    let requests = 0, edit = false;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        if (url === '/api/tipsy-isle/health') return new Response('{}', { status:404 });
        requests++;
        const sent = JSON.parse(init.body).messages;
        const rows = JSON.parse(sent.at(-1).content);
        assert.ok(sent[0].content.includes(rows[0].floor===1?'上一归档锚点：无':'上一归档锚点：{"storyTime":"次日","location":"码头"}'));
        const prior = JSON.parse(sent[0].content.split('\n').at(-1));
        if (edit) workspaceStore.setState(draft => { draft.messages[0].content += '已编辑'; });
        const factChanges = prior.length ? {add:[],close:[{id:prior[0].id,floor:rows[0].floor,storyTime:'次晨',status:'fulfilled',reason:'已返回码头'}]} :
            { add:[{category:'promise',entities:['岛民'],statement:'约好天亮回来',floor:rows[0].floor,storyTime:'昨晚'}],close:[] };
        const answer = { toFloor:rows[1].floor,storyTime:'次日',location:'码头',participants:['岛民'],summary:'他们约好明天回来。', factChanges,
            verbatimQuotes:['潮水要涨了。','明天再来。'].map((quote,index) => ({speaker:'岛民',quote,floor:rows[index].floor})) };
        return Response.json({choices:[{message:{role:'assistant',content:JSON.stringify(answer)}}]});
    });
    const start = await sceneWaterLevel(); assert.ok(start.used >= start.available * start.marks.high);
    await archiveSceneMemory();
    const end = await sceneWaterLevel(); assert.ok(end.used <= end.available * end.marks.low); assert.equal(requests,2);
    assert.deepEqual(end.working.map(node => node.id), messages.slice(4).map(node => node.id));
    assert.equal(end.facts[0].status,'fulfilled'); assert.equal(end.facts[0].validUntil.messageId, 'm2');
    await archiveSceneMemory(); assert.equal(requests,2);
    workspaceStore.setState({ messages }); edit = true;
    await assert.rejects(archiveSceneMemory(), /已丢弃/);
    assert.equal((await sceneWaterLevel()).last, undefined);
    workspaceStore.setState({messages,activeLeafId:'m6'}); edit=false;
    await archiveSceneMemory();
    const settled = workspaceStore.getState();
    workspaceStore.setState({activeLeafId:'m1'}); assert.equal(scenePath().facts[0].status,'active');
    workspaceStore.setState(settled); assert.equal(scenePath().facts[0].status,'fulfilled');
    workspaceStore.setState({messages:settled.messages.map((node,index) => index === 2 ? {...node,content:'重写兑现前的原文'} : node)});
    assert.equal(scenePath().facts[0].status,'active');
});

const draft = {category:'promise',entities:['岛民'],statement:'明晨到码头',floor:1,storyTime:'第一天夜'};

test('archive caps every request including instructions and facts; cancellation resumes the saved checkpoint', async t => {
    const before = workspaceStore.getState(), settings = schemaRegistryStore.getState();
    t.after(()=>{workspaceStore.setState(before);schemaRegistryStore.setState(settings);});
    const hidden = 'data:image/png;base64,'+'A'.repeat(17000);
    const messages = Array.from({length:68},(_,floor)=>({...nodes[0],floor,id:`floor${floor}`,parentId:floor?`floor${floor-1}`:null,parentSwipeId:floor?`s${floor-1}`:undefined,swipeIds:[`s${floor}`],
        content:`潮水要涨了。明天再来。${'x'.repeat(410)}<img src="${hidden}"><tipsy-lumina>不该发送分镜</tipsy-lumina><UpdateVariable>变量操作</UpdateVariable>`,extra:{illustration:hidden}}));
    workspaceStore.setState({messages,activeChatId:'archive-batches',activeLeafId:'floor67'});
    const profile = profileFromSettings('摘要',{'api.context_window':32768,'api.model':'relay','api.custom_url':'https://example.invalid'});
    schemaRegistryStore.setState({values:{...settings.values,'memory.auto':true,'memory.profile':profile.id,'api.connection_profiles':[profile], 'api.context_window':5000,'sampler.max_tokens':64,'api.model':'relay','sampler.tokenizer':'estimate'}});
    const route = scenePath().branchId, starts=[], saved=[]; let stop=true, timeout=false;
    t.mock.method(platformStorage,'saveSnapshots',async()=>{saved.push(scenePath().arcs.at(-1)?.time.toFloor);});
    t.mock.method(globalThis,'fetch',async(url,init)=>{
        if(url==='/api/tipsy-isle/health')return new Response('',{status:404});
        const req=JSON.parse(init.body), rows=JSON.parse(req.messages[1].content); starts.push(rows[0].floor);
        assert.ok(rows.length<=24); assert.equal(req.max_tokens,16384);
        assert.ok(req.messages.reduce((total,row)=>total+countTokens(row.content)+8,0)<=32768*.4);
        assert.ok(req.messages.reduce((total,row)=>total+Buffer.byteLength(row.content)+8,0)+req.max_tokens+Math.ceil(32768*.05)<32768);
        assert.doesNotMatch(JSON.stringify(req.messages),/data:image|变量操作|不该发送分镜/);
        assert.match(archiveActivity.getState().byBranch[route],new RegExp(`#${rows[0].floor}–#${rows.at(-1).floor}`));
        if(stop && starts.length===2){cancelSceneArchive(route);init.signal.throwIfAborted();}
        if(timeout)throw new DOMException('signal timed out','TimeoutError');
        const answer={storyTime:'清晨',location:'码头',participants:['岛民'],summary:'重返码头',toFloor:rows.at(-2).floor,
            verbatimQuotes:['潮水要涨了。','明天再来。'].map(quote=>({quote,speaker:'岛民',floor:rows[0].floor})),
            factChanges:{add:[{...draft,floor:rows[0].floor,statement:`第${rows[0].floor}楼约定`}],close:[]}};
        return Response.json({choices:[{message:{content:'```json\n'+JSON.stringify(answer)+'\n```'},finish_reason:'stop'}]});
    });
    assert.ok((await sceneWaterLevel()).backlog<35000); assert.ok(messages.reduce((sum,node)=>sum+node.content.length,0)>1000000);
    recordStoryBudget(workspaceStore.getState(),4512,18000); assert.equal((await sceneWaterLevel()).request.used,4512);
    assert.match(await archiveSceneMemory(true),/取消/);
    const checkpoint=scenePath().arcs.at(-1).time.toFloor;
    assert.deepEqual(saved,[checkpoint]); assert.equal(scenePath().facts.length,1); assert.equal(starts[1],checkpoint+1);
    stop=false;timeout=true;await assert.rejects(archiveSceneMemory(true),/第 1 批归档请求超时/);
    assert.deepEqual(saved,[checkpoint]);assert.equal(scenePath().facts.length,1);
    timeout=false;const resumed=starts.length;await archiveSceneMemory(true); assert.equal(starts[resumed],checkpoint+1);
    assert.ok(saved.length>=3);assert.equal(scenePath().facts.length,saved.length); assert.equal(scenePath().arcs.length,saved.length);
    const level=await sceneWaterLevel();assert.equal(level.working.length,1);assert.ok(level.workingTokens>level.backlog);assert.equal(archiveActivity.getState().byBranch[route],undefined);
});

test('batch token ceiling holds for large connections, large facts and a single oversized floor',()=>{
    const rows=Array.from({length:30},(_,floor)=>({...nodes[0],floor,content:'abc'.repeat(400)}));
    const million=Array.from({length:500},(_,floor)=>({...nodes[0],floor,content:'x'.repeat(2200)}));
    const bounded=archiveBatch(million,[],'说明',64000,text=>text.length);
    assert.ok(bounded.candidates.length<12 && bounded.candidates.length>=2); assert.equal(bounded.candidates[0].floor,0); assert.ok(bounded.user.length+bounded.system.length+64<=24000);
    const facts=Array.from({length:700},(_,index)=>makeFact({...draft,statement:`约定${index}`},nodes));
    const batch=archiveBatch(rows,facts,'只返回 JSON',200000,text=>Buffer.byteLength(text));
    assert.ok(batch.candidates.length<24); assert.ok(Buffer.byteLength(batch.user+batch.system)+64<=24000);
    assert.throws(()=>archiveBatch([{...rows[0],content:'z'.repeat(30000)},...rows],[],'说明',200000,text=>text.length),/不会跳过原文/);
    assert.equal(archiveText({...nodes[0],content:'前<!--备注--><script>附件</script>![海报](data:image/png;base64,AA==)后'}),'前海报后');
});

test('archive projects only visible prose from cards and preserves time and quoted dialogue',()=>{
    const junk='X'.repeat(40000), source=`<scene_time>次晨</scene_time><draft>不是真实剧情</draft><content><now_plot><div data-layout="${junk} > x" style="color:red">她说：<b>去码头</b>。<span hidden><i>隐藏信息</i></span></div><svg><svg><text>图层</text></svg></svg><script>render()</script><style>.map{}</style><pic>图库/1</pic></now_plot></content><summary>重复正文</summary><action>备选行动</action><update><json_patch>${junk}</json_patch></update><StatusPlaceHolderImpl/>`;
    const node={...nodes[0],content:source}, text=archiveText(node);
    assert.match(text,/次晨\s*她说：去码头。/); assert.ok(text.length<25);
    assert.equal(node.content,source); assert.equal(archiveText({...node,content:'<story>没有模板的对话</story>'}),'没有模板的对话');
    assert.equal(archiveText({...node,content:'&lt;div title=&quot;布局&quot;&gt;留下对话&lt;/div&gt;&lt;script&gt;隐藏代码&lt;/script&gt;'}),'留下对话');
    const batch=archiveBatch(Array.from({length:30},(_,floor)=>({...node,floor})),[],'说明',32000,value=>value.length);
    assert.equal(batch.candidates.length,24); assert.ok(!batch.user.includes('data-layout'));
});

test('a stationary conversation archives a manual beat with facts even after the model declines a scene',async t=>{
    const before=workspaceStore.getState(), config=schemaRegistryStore.getState();t.after(()=>{workspaceStore.setState(before);schemaRegistryStore.setState(config);});
    const rows=Array.from({length:32},(_,floor)=>({...nodes[0],floor,id:`beat${floor}`,parentId:floor?`beat${floor-1}`:null,parentSwipeId:floor?`s${floor-1}`:undefined,swipeIds:[`s${floor}`],content:`仍在书房。第${floor+1}次商议。`}));
    workspaceStore.setState({messages:rows,activeChatId:'no-transition',activeLeafId:'beat31'});
    schemaRegistryStore.setState({values:{...config.values,'memory.profile':'current','api.context_window':200000,'api.custom_url':'https://example.invalid','api.model':'relay'}});
    t.mock.method(platformStorage,'saveSnapshots',async()=>{}); let calls=0, tail=false;
    t.mock.method(globalThis,'fetch',async(url,init)=>{if(url==='/api/tipsy-isle/health')return new Response('',{status:404});
        const sent=JSON.parse(init.body).messages;assert.match(sent[0].content,tail?/可返回 null/:/不得返回 null/);assert.equal(JSON.parse(sent[1].content).length,tail?4:24);
        calls++;
        const system=sent[0].content, retry=[2,4].includes(calls);
        assert.equal(system.startsWith('上次没有给出完整归档。'),retry);assert.match(system,/150–300个中文字/);assert.match(system,/人物统一用有依据的角色全名/);
        if(retry){assert.match(system,/toFloor 必须等于本批倒数第二楼/);assert.doesNotMatch(system,/至少返回 \{"factChanges"/);}
        const complete={toFloor:23,storyTime:'次日',location:'书房',participants:['岛民'],summary:'在书房议定明晨的约定。',verbatimQuotes:[{quote:'仍在书房。',floor:1,speaker:'岛民'}],factChanges:{add:[draft],close:[]}};
        return Response.json({choices:[{message:{content:JSON.stringify(calls===2?complete:calls===4?{factChanges:complete.factChanges}:null)}}]});});
    await archiveSceneMemory(true);const path=scenePath();assert.equal(calls,2);assert.equal(path.arcs[0].time.toFloor,23);assert.equal(path.facts[0].category,'promise');assert.ok(path.arcs[0].verbatimQuotes.every(quote=>rows[quote.floor-1].content.includes(quote.quote)));
    workspaceStore.setState({messages:rows,activeLeafId:'beat31'});await archiveSceneMemory(true);assert.equal(calls,4);assert.equal(scenePath().arcs[0].time.toFloor,23);assert.equal(scenePath().facts.length,0);
    tail=true;workspaceStore.setState({messages:rows.map(node=>({...node,content:node.content.repeat(100)})),activeLeafId:'beat3'});
    const profile=profileFromSettings('摘要',{'api.context_window':65536,'api.model':'relay','api.custom_url':'https://example.invalid'});
    schemaRegistryStore.setState({values:{...config.values,'memory.profile':profile.id,'api.connection_profiles':[profile],'memory.auto':true,'sampler.max_tokens':64,'api.context_window':1024}});
    assert.match(await archiveSceneMemory(),/尾段保留原文/);assert.equal(calls,5);assert.equal(scenePath().arcs.length,0);
});

test('archive applies the selected connection output cap and omits unnegotiated reasoning fields',()=>{
    const profile=profileFromSettings('small',{'api.max_output_tokens':1536,'api.model':'o3-mini'});
    assert.equal(settingsPatchFromProfile(profile)['api.max_output_tokens'],1536);
    assert.equal(archiveBatch(nodes,[],'说明',32000,text=>text.length,undefined,profile.maxOutputTokens).output,1536);
    assert.equal(archiveBatch(nodes,[],'说明',8192,text=>text.length).output,4096);
    assert.equal(archiveBatch(nodes,[],'说明',200000,text=>text.length).output,16384);
    assert.deepEqual(archiveModelParameters(profile,1536),{max_completion_tokens:1536,reasoning_effort:'low'});
    for(const change of [{model:'gpt-4o'},{model:'gpt-5-pro'},{baseUrl:'https://relay.invalid/v1'},{source:'custom'}]){
        assert.deepEqual(archiveModelParameters({...profile,...change},1536),{max_tokens:1536});
    }
    assert.deepEqual(archiveModelParameters({...profile,source:'openai-responses'},1536),{max_tokens:1536,reasoning_effort:'low'});
    assert.deepEqual(archiveModelParameters({...profile,source:'makersuite',model:'gemini-2.5-flash',baseUrl:'https://generativelanguage.googleapis.com/v1beta'},1536),{max_tokens:1536,reasoning_effort:'low'});
});

test('archive halves only on a timeout with at least six floors, never on cancellation, truncation or other errors',async t=>{
    const before=workspaceStore.getState(), config=schemaRegistryStore.getState();t.after(()=>{workspaceStore.setState(before);schemaRegistryStore.setState(config);});
    const rows=Array.from({length:20},(_,floor)=>({...nodes[0],floor,id:`half${floor}`,parentId:floor?`half${floor-1}`:null,parentSwipeId:floor?`s${floor-1}`:undefined,swipeIds:[`s${floor}`],content:`第${floor+1}楼。白帆离港了。`}));
    const profile=profileFromSettings('摘要',{'api.custom_url':'https://relay.invalid/v1','api.model':'o3-mini','api.max_output_tokens':1250});
    schemaRegistryStore.setState({values:{...config.values,'memory.profile':profile.id,'api.connection_profiles':[profile],'api.max_output_tokens':200,'sampler.max_tokens':64,'api.context_window':200000}});
    let mode, sent=[], commits=0;
    t.mock.method(platformStorage,'saveSnapshots',async()=>{commits++;});
    t.mock.method(globalThis,'fetch',async(url,init)=>{
        if(url==='/api/tipsy-isle/health')return new Response('',{status:404});
        const req=JSON.parse(init.body), batch=JSON.parse(req.messages[1].content);
        sent.push(batch.map(row=>row.floor));assert.match(req.messages[0].content,/factChanges.add 建议最多 6–8 条/);
        assert.equal(req.stream,true);assert.equal(req.max_tokens,1250);assert.ok(!('reasoning_effort' in req));
        if(mode==='stale') workspaceStore.setState(state=>{state.messages[0].content+='（历史已编辑）';});
        if(mode==='abort')throw new DOMException('aborted','AbortError');
        if(mode==='http')return new Response(null,{status:503});
        const done=sent.length===2 && ['timeout','six'].includes(mode);
        if(!done && ['timeout','six','five','again','stale'].includes(mode))throw new DOMException('signal timed out','TimeoutError');
        const answer={toFloor:batch.at(-2).floor,storyTime:'清晨',location:'码头',participants:['岛民'],summary:'白帆离港',verbatimQuotes:[{quote:'白帆离港了。',speaker:'岛民',floor:batch[0].floor}],factChanges:{add:[],close:[]}};
        const content=done?JSON.stringify(answer):mode==='malformed'?'{"key":oops}':'```json\n{"summary":"未完';
        return Response.json({choices:[{finish_reason:done||mode==='tail'||mode==='malformed'?'stop':'length',message:{content}}]});
    });
    for(mode of ['timeout','six','five','again','abort','http','length','tail','malformed','stale']){
        sent=[];commits=0;const length=mode==='five'?5:mode==='six'?6:20;
        workspaceStore.setState({messages:rows,activeChatId:mode,activeLeafId:`half${length-1}`});
        if(mode==='timeout'||mode==='six'){
            await archiveSceneMemory(true);assert.equal(scenePath().arcs[0].time.toFloor,length/2-1);assert.equal((await sceneWaterLevel()).working[0].floor+1,length/2);assert.equal(commits,1);
        }else{
            const expected={stale:/场景或设置已改变/,malformed:/不是完整的 JSON/,five:/第 1 批归档请求超时。已保存 0 批/,again:/第 1 批归档请求超时/,abort:/已中止/,http:/HTTP 503/};
            await assert.rejects(archiveSceneMemory(true),expected[mode]??/截断/);
            assert.equal(commits,0);assert.equal(scenePath().arcs.length,0);
        }
        assert.deepEqual(sent.map(batch=>batch.length),['timeout','six','again'].includes(mode)?[length,length/2]:[length]);
        if(sent.length===2) assert.deepEqual(sent[1],sent[0].slice(0,length/2));
    }
});

test('archive idle deadline resets on wire activity but the 240-second ceiling never moves',t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const tick=ms=>t.mock.timers.tick(ms);
    const parent=new AbortController();
    const quiet=archiveRequestDeadline(parent.signal);tick(119999);assert.equal(quiet.signal.aborted,false);
    quiet.received();tick(119999);assert.equal(quiet.signal.aborted,false);tick(1);
    assert.equal(quiet.signal.reason.name,'TimeoutError');assert.match(quiet.signal.reason.message,/120/);quiet.close();
    const busy=archiveRequestDeadline(parent.signal);
    for(const delay of [100000,100000,39999]){tick(delay);busy.received();assert.equal(busy.signal.aborted,false);}
    tick(1);assert.equal(busy.signal.reason.name,'TimeoutError');assert.match(busy.signal.reason.message,/240/);busy.close();
    const closed=archiveRequestDeadline(parent.signal);closed.close();tick(240000);assert.equal(closed.signal.aborted,false);
});

test('archive receives SSE heartbeat and reasoning as activity before any JSON text',async t=>{
    const frames=[': heartbeat\n\n','data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n\n','data: {"choices":[{"delta":{"content":"{}"},"finish_reason":"stop"}]}\n\n','data: [DONE]\n\n'];
    let activity=0;const tokens=[];
    t.mock.method(globalThis,'fetch',async url=>url==='/api/tipsy-isle/health'?new Response('',{status:404}):new Response(new ReadableStream({start(controller){for(const frame of frames)controller.enqueue(new TextEncoder().encode(frame));controller.close();}}),{headers:{'content-type':'text/event-stream'}}));
    const result=await streamLlmCompletion({archiveResponse:true,stream:true,source:'openai',baseUrl:'https://example.invalid',apiKey:'',model:'relay',messages:[],parameters:{},onResponseData(){activity++;},onToken(content,reasoning){tokens.push([activity,content,reasoning]);}});
    assert.equal(activity,1+frames.length);assert.deepEqual(tokens,[[3,'','thinking'],[4,'{}','']]);assert.deepEqual(parseArchiveResponse(result.content,result.finishReason),{});
});

test('timing out a stalled SSE or buffered JSON body releases the reader without waiting for another token',async t=>{
    let response;
    t.mock.method(globalThis,'fetch',async url=>url==='/api/tipsy-isle/health'?new Response('',{status:404}):response);
    for(const type of ['text/event-stream','application/json']){
        let cancelled=false, received;
        const reading=new Promise(resolve=>{received=resolve;});
        response=new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode(' '));},cancel(){cancelled=true;}}),{headers:{'content-type':type}});
        const controller=new AbortController();let activity=0;
        const request=streamLlmCompletion({archiveResponse:true,stream:true,source:'openai',baseUrl:'https://example.invalid',apiKey:'',model:'relay',messages:[],parameters:{},signal:controller.signal,onResponseData(){if(++activity===2)received();},onToken(){}});
        await reading;controller.abort(new DOMException('signal timed out','TimeoutError'));
        await assert.rejects(request,{name:'TimeoutError'});assert.ok(cancelled);assert.equal(response.body.locked,false);
        assert.equal(diagnosticsStore.getState().entries.at(-1).code,'TimeoutError');
    }
});

test('archive distinguishes empty, filtered, truncated, fenced JSON and relay HTML on the wire',async t=>{
    const valid='{"storyTime":"次日"}'; assert.deepEqual(parseArchiveResponse('```JSON\n'+valid+'\n```','stop'),JSON.parse(valid));
    assert.throws(()=>parseArchiveResponse(valid,'length'),/摘要输出被截断/); assert.throws(()=>parseArchiveResponse('','content_filter'),/内容拦截/);
    assert.throws(()=>parseArchiveResponse('  ','stop'),/空响应/); assert.throws(()=>parseArchiveResponse('{"summary":"未完','stop'),/不是完整的 JSON/);
    assert.match(diagnosticsStore.getState().entries.at(-1).detail,/未完/);
    let reply; t.mock.method(globalThis,'fetch',async url=>url==='/api/tipsy-isle/health'?new Response('',{status:404}):reply);
    const run=async()=>{const packet=await streamLlmCompletion({archiveResponse:true,stream:false,source:'openai',baseUrl:'https://example.invalid',apiKey:'',model:'relay',messages:[],parameters:{},onToken(){}});return parseArchiveResponse(packet.content,packet.finishReason);};
    for(const [response,reason] of [[new Response(null,{status:204}),/空响应/],[new Response(' ',{headers:{'content-type':'application/json'}}),/空响应/],
        [new Response('<html>bad gateway</html>'),/HTML/],[new Response('{"choices":'),/中转站响应不是完整的 JSON/],[new Response('offline',{status:503}),/HTTP 503/],
        [Response.json({choices:[{finish_reason:'content_filter'}]}),/内容拦截/],[Response.json({choices:[{message:{content:'{'},finish_reason:'length'}]}),/摘要输出被截断/]]){
        reply=response;await assert.rejects(run,reason);
    }
});
test('terminal transitions preserve evidence, pinned status and the earlier snapshot', () => {
    const fact = {...makeFact(draft,nodes),pinned:true};
    for (const status of ['fulfilled','superseded','invalidated']) {
        const close = {id:fact.id,status,floor:3,storyTime:'第二天清晨',reason:'新的剧情证据'};
        const changes = extractChanges({add:status === 'superseded' ? [{...draft,supersedes:fact.id,statement:'改在车站会合',floor:3}] : [],close:[close]},nodes,[fact]);
        if(status==='superseded')assert.equal(changes.find(change=>change.kind==='add').fact.supersedes,fact.id);
        const result = new Map([[fact.id,fact]]); changes.forEach(change => applyFactChange(result,change));
        const old = result.get(fact.id);
        assert.deepEqual(old.validUntil,{floor:3,messageId:'m2',storyTime:'第二天清晨',reason:'新的剧情证据'});
        assert.equal(old.status,status); assert.ok(old.pinned); assert.equal(fact.status,'active');
        assert.throws(() => extractChanges({add:[],close:[close]},nodes,[old]));
        assert.throws(() => extractChanges({add:[],close:[close]},nodes.slice(0,2),[fact]));
        if (status === 'superseded') assert.equal([...result.values()].filter(item => item.status === 'active').length,1);
    }
});

test('L2 is literal, stable after L1, bounded including framing, and subject to final hard guard', async () => {
    const fact = makeFact({...draft,statement:'{{user}} 的约定'},nodes);
    const pinned = {...fact,pinned:true,status:'fulfilled',validUntil:{...fact.validFrom,reason:'已到场'}};
    const past = {...pinned,id:'old',pinned:false};
    const facts = [past,pinned,...Array.from({length:70},(_,index) => ({...fact,id:String(index)}))];
    const projection = ledgerMessages(facts,text => Buffer.byteLength(text));
    assert.ok(projection.tokens <= 1200); assert.ok(projection.messages.length < facts.length); assert.ok(projection.messages[0].sourceId.endsWith(pinned.id));
    const assemble = messages => assemblePromptPipeline({...input(messages),sceneMemory:{branchId:'A',arcs:[first],facts:[pinned,past]}});
    const initial = await assemble(nodes.slice(0,4)), next = await assemble(nodes);
    assert.deepEqual(initial.messages.slice(0,4),next.messages.slice(0,4));
    assert.deepEqual(initial.messages.slice(1,4).map(message => message.sourceId),[`scene:${first.id}`,`ledger:keep:${pinned.id}`,'ledger:past:old']);
    assert.match(initial.messages[2].content,/\{\{user\}\}/);
    const [keep, stale] = initial.messages.slice(2,4), history = initial.messages.at(-1);
    const oldHistory = {...history,sourceId:'older',content:'pending history'};
    const count = value => value.length;
    const limit = Math.ceil((keep.content.length + history.content.length + oldHistory.content.length + 30 + 20) / .95);
    const fit = guardMessages([keep,stale,oldHistory,history],{limit,response:20,historyIds:['older']},count);
    assert.deepEqual(fit.messages,[keep,oldHistory,history]); assert.equal(fit.droppedFacts,1);
    assert.throws(() => guardMessages([keep,history],{limit:40,response:20},count),/未发送请求/);
    assert.equal(facts.length,72);
});

test('manual ledger and chapter overlays cannot cross routes, edits, rewinds, swipes or stale editor versions', async t => {
    const before = workspaceStore.getState(); t.after(() => workspaceStore.setState(before));
    t.mock.method(platformStorage,'saveSnapshots',async () => {});
    const messages = nodes.map((node,index) => ({...node,parentSwipeId:nodes[index-1]?.swipeIds[0]}));
    workspaceStore.setState({messages,activeChatId:'ledger',activeLeafId:'m6'});
    const branch = scenePath().branchId;
    const arc = {...first,branchId:branch};
    workspaceStore.setState(state => {state.messages[1].sceneArcs = [arc];});
    await editSceneMemory(scenePath().version,{kind:'add',draft});
    const original = scenePath(), id = original.facts[0].id;
    await editSceneMemory(original.version,{kind:'pin',id,pinned:true});
    await assert.rejects(editSceneMemory(original.version,{kind:'remove',id}),/变化/);
    await editSceneMemory(scenePath().version,{kind:'correct',id:arc.id,fields:{...arc,storyTime:'第一天傍晚',summary:'修正后的记述'}});
    assert.equal(scenePath().arcs[0].summary,'修正后的记述'); assert.notEqual(workspaceStore.getState().messages[1].sceneArcs[0].summary,'修正后的记述');
    const page = await readLedgerPage(branch,0,1); assert.equal(page.chapters[0].storyTime,'第一天傍晚'); assert.ok(!('facts' in page));
    await assert.rejects(readLedgerPage('other',0,1));
    const saved = workspaceStore.getState();
    for (const patch of [{activeLeafId:'m3'}, {activeChatId:'other'}, {messages:saved.messages.map((node,index)=>index===0?{...node,content:'不一样的过去'}:node)},
        {messages:saved.messages.map((node,index)=>index===6?{...node,swipeIds:['另一个候选']}:node)}]) {
        workspaceStore.setState(patch); assert.deepEqual(scenePath().facts,[]); assert.notEqual(scenePath().arcs[0]?.summary,'修正后的记述'); workspaceStore.setState(saved);
    }
    await editSceneMemory(scenePath().version,{kind:'remove',id}); assert.deepEqual(scenePath().facts,[]);
    await editSceneMemory(scenePath().version,{kind:'retire',id:arc.id}); assert.deepEqual(scenePath().arcs,[]);
    assert.equal(workspaceStore.getState().messages[1].sceneArcs[0].id,arc.id);
});

const lengthOf = text => text.length;
test('page-in searches only visible, evicted originals on the active route and selected swipe', async t => {
    const state = workspaceStore.getState(); t.after(() => workspaceStore.setState(state));
    const messages = nodes.map((node,index) => ({...node,parentSwipeId:nodes[index-1]?.swipeIds[0],content:'一路平安'}));
    messages[1] = {...messages[1],swipes:['铜钥匙在错误候选','铜钥匙留在书房'],swipeIds:['错误','选中'],content:'铜钥匙在错误候选'};
    messages[2].parentSwipeId = '选中'; messages[2].content = '铜钥匙已隐藏'; messages[2].isHidden = true;
    messages[4].content = '铜钥匙在工作窗'; messages[5].content = '还记得铜钥匙吗？';
    const branch = {...messages[1], id:'other',swipeIds:['fork'],swipes:['铜钥匙在旁支'],content:'铜钥匙在旁支',branchOrigin:'m1'};
    workspaceStore.setState({messages:[...messages,branch],activeChatId:'recall',activeLeafId:'m5'});
    const route = scenePath(), request = {...input(activePath(messages,'m5')),recallVersion:route.version};
    const getPages = () => pageIn(request,{recallBeforeFloor:4},'relay',new AbortController().signal);
    const pages = await getPages();
    assert.deepEqual(pages.map(page => page.sourceId),['recall:m1']); assert.match(pages[0].content,/第2楼 · 故事时间未载明.*\n铜钥匙留在书房/s);
    for (const leaf of ['m1','other']) { workspaceStore.setState({activeLeafId:leaf}); assert.deepEqual(await getPages(),[]); }
    workspaceStore.setState({activeLeafId:'m5'});
    assert.deepEqual(await pageIn({...request,interceptedHistory:[{role:'user',messageId:'m5',content:'铜钥匙'}]},{recallBeforeFloor:4},'relay',new AbortController().signal),[]);
    workspaceStore.setState(draft => {draft.messages[1].swipes[1] = '修改后的原文';}); assert.deepEqual(await getPages(),[]);
});

test('entity/time clues and validated provider slices share one quota with BM25 and optional vectors', async t => {
    const docs = recallDocuments(nodes,6,'A',[first],[makeFact({...draft,entities:['旧铜钟'],storyTime:'七月初七'},nodes)]);
    const fields = rankRecall(docs,'旧铜钟'); assert.equal(fields[0].doc.node.id,'m0');
    assert.ok(rankRecall(docs,'七月初七')[0].score >= 2);
    assert.ok(rankRecall(docs,'','码头')[0].score > 0);
    const ranked = rankRecall(docs,'zzzz');
    const refs = [{messageId:'m0',swipeId:'其他',start:0,length:1},{messageId:'m1',swipeId:'候选1',start:1000,length:1},
        {messageId:'m2',swipeId:'候选2',start:2,length:3},{messageId:'m6',swipeId:'候选6',start:0,length:5}];
    const pages = recallMessages(ranked,refs,new Map(),lengthOf);
    assert.deepEqual(pages.map(page => page.sourceId),['recall:m2']); assert.ok(pages[0].content.endsWith('\n'+nodes[2].content.slice(2,5)));
    assert.deepEqual(recallMessages(ranked,[],new Map(),lengthOf),[]);
    let failure = false, calls = 0;
    t.mock.method(globalThis,'fetch', async (url,init) => {
        if (url === '/api/tipsy-isle/health') return new Response('',{status:404});
        calls++; if (failure) return new Response('',{status:503});
        const body = JSON.parse(init.body); return Response.json({data:body.input.map((text,index) => ({index,embedding:text === 'zzzz' || text === nodes[4].content ? [0,1] : [1,0]})).reverse()});
    });
    const signal = new AbortController().signal, settings = {'vectors.url':'https://example.invalid/v1','vectors.model':'test'};
    assert.equal((await recallSimilarities(ranked,'zzzz',{...settings,'memory.vector_recall':false},signal)).size,0); assert.equal(calls,0);
    const scores = await recallSimilarities(ranked,'zzzz',settings,signal);
    assert.deepEqual(recallMessages(ranked,[],scores,lengthOf).map(page => page.sourceId),['recall:m4']);
    await recallSimilarities(ranked,'zzzz',settings,signal); assert.equal(calls,1);
    failure = true; assert.equal((await recallSimilarities(ranked,'different',settings,signal)).size,0);
    assert.equal(recallMessages(fields,[],new Map(),lengthOf)[0].sourceId,'recall:m0');
    const full = recallMessages(fields,[],new Map(docs.map(doc => [doc.node.id,1])),text => Buffer.byteLength(text));
    assert.equal(full.length,3); assert.ok(full.reduce((sum,message) => sum+message.tokens+8,0)<=900);
});

test('the real sliding window supplies the cutoff even without L1; a rewind during embedding discards the pending tail', async t => {
    const state = workspaceStore.getState(), config = schemaRegistryStore.getState();
    t.after(() => {workspaceStore.setState(state); schemaRegistryStore.setState(config);});
    const messages = nodes.map((node,index) => ({...node,parentSwipeId:nodes[index-1]?.swipeIds[0],
        content:index===0?'月牙铜铃埋在墙下。':index===5?'月牙铜铃在哪里？':'绕岛而行。'.repeat(60)})).slice(0,6);
    workspaceStore.setState({messages,activeChatId:'sliding',activeLeafId:'m5'});
    const request = {...input(messages),maxContextTokens:650,recallVersion:scenePath().version};
    const assembled = await assemblePromptPipeline(request);
    assert.ok(assembled.recallBeforeFloor>1); assert.ok(!assembled.messages.some(message=>message.sourceId==='m0'));
    const run = () => pageIn(request,assembled,'relay',new AbortController().signal);
    const recalls = await run(); assert.ok(recalls.some(message=>message.sourceId==='recall:m0'));
    const kept = new Set(assembled.messages.map(message=>message.sourceId)); assert.ok(recalls.every(message=>!kept.has(message.sourceId.slice(7))));
    schemaRegistryStore.setState({values:{...config.values,'vectors.url':'https://race.invalid/v1','vectors.model':'mock'}});
    let count = 0;
    t.mock.method(globalThis,'fetch',async (url,init) => {
        if(url==='/api/tipsy-isle/health')return new Response('',{status:404});
        count++; workspaceStore.setState({activeLeafId:'m1'});
        return Response.json({data:JSON.parse(init.body).input.map((_,index)=>({index,embedding:[1,0]}))});
    });
    assert.deepEqual(await run(),[]); assert.equal(count,1);
});

test('L1-B freezes only the oldest 4–6 scenes, survives append, and rolls back with its source', async t => {
    const state = workspaceStore.getState(), config = schemaRegistryStore.getState();
    t.after(() => {workspaceStore.setState(state); schemaRegistryStore.setState(config);});
    t.mock.method(platformStorage,'saveSnapshots',async () => {});
    const messages = Array.from({length:15},(_,floor) => ({...nodes[floor%7],floor,id:`v${floor}`,parentId:floor?`v${floor-1}`:null,parentSwipeId:floor?`s${floor-1}`:undefined,swipeIds:[`s${floor}`]}));
    workspaceStore.setState({messages,activeChatId:'volumes',activeLeafId:'v14'});
    const route = scenePath().branchId, arcs = [];
    for (let start=0; start<14; start+=2) {
        const arc = {...scene(messages.slice(start),arcs.at(-1)?.id ?? null),branchId:route};
        arc.time.storyTime = `第${start+1}日`;
        if (!start) arc.factChanges = [{kind:'add',fact:makeFact({...draft,category:'milestone',statement:'海岛重新通航'},messages)}];
        arcs.push(arc);
    }
    workspaceStore.setState(draft => {for (const arc of arcs) draft.messages[arc.time.toFloor-1].sceneArcs = [arc];});
    const facts = scenePath().facts;
    assert.equal(nextVolume(arcs,[],facts,200000,lengthOf),undefined); assert.equal(nextVolume(arcs.slice(0,3),[],facts,10,lengthOf),undefined);
    assert.equal(nextVolume(arcs.slice(0,4),[],facts,10,lengthOf).arcIds.length,4);
    schemaRegistryStore.setState({values:{...config.values,'memory.auto':true,'memory.profile':'current','api.custom_url':'https://example.invalid','api.model':'relay','sampler.tokenizer':'estimate','sampler.max_tokens':64,'api.context_window':4800}});
    assert.match(await archiveSceneMemory(),/已合并 1 卷/);
    const saved = workspaceStore.getState(), memory = scenePath(), [volume] = memory.volumes;
    assert.deepEqual(volume.arcIds,arcs.slice(0,6).map(arc=>arc.id)); assert.deepEqual(memory.loose,[arcs[6]]);
    assert.deepEqual([volume.fromFloor,volume.toFloor,volume.fromTime,volume.toTime],[1,12,'第1日','第11日']); assert.match(volume.milestones.join(),/海岛重新通航/);
    const assemble = messages => assemblePromptPipeline({...input(messages),sceneMemory:{branchId:route,volumes:[volume],arcs:[],facts}});
    const old = await assemble(messages.slice(0,13)), next = await assemble(messages);
    assert.equal(old.recallBeforeFloor,13); assert.deepEqual(old.messages.slice(0,3),next.messages.slice(0,3));
    assert.equal(old.messages[1].content,volumeMessage(volume)); assert.equal(old.messages[3].sourceId,'v12');
    const ranked = rankRecall(recallDocuments(messages,13,route,arcs,facts),'码头');
    const pages = recallMessages(ranked,[],new Map(),lengthOf), tailed = appendRecallTail(next.messages,pages);
    assert.ok(pages.length); assert.deepEqual(tailed.slice(0,next.messages.length),next.messages); assert.deepEqual(tailed.slice(next.messages.length),pages);
    for (const patch of [{activeChatId:'fork'},{activeLeafId:'v10'},
        {messages:saved.messages.map((node,index)=>index===0?{...node,content:'改过的原文'}:node)},
        {messages:saved.messages.map((node,index)=>index===5?{...node,swipeIds:['新候选']}:node)}]) {
        workspaceStore.setState(patch); assert.deepEqual(scenePath().volumes,[]); workspaceStore.setState(saved); assert.deepEqual(scenePath().volumes,[volume]);
    }
    assert.deepEqual(validVolumes(saved.messages,arcs.map((arc,index)=>index===1?{...arc,summary:'后来修正'}:arc),facts).volumes,[]);
});

test('final transport drops lower ranked pages before recent facts, history or the real user', async t => {
    const [best,second] = recallMessages(rankRecall(recallDocuments(nodes,4,'A',[first],[]),'码头'),[],new Map(),lengthOf);
    const base = [{role:'system',sourceId:'ledger:past:old',content:'past'},{role:'assistant',sourceId:'history',content:'old'},{role:'user',sourceId:'turn',content:'question'}];
    const budget = {limit:Math.ceil((base.reduce((total,item)=>total+item.content.length+8,0)+best.content.length+8+6+8)/.95),response:8,historyIds:['history','turn'],tokenizer:'estimate'};
    const result = guardMessages(appendRecallTail(base,[best,second]),budget,lengthOf);
    assert.equal(result.droppedRecall,1); assert.equal(result.droppedFacts,0); assert.deepEqual(result.messages,[...base,best]);
    let sent; t.mock.method(globalThis,'fetch',async (url,init) => {if (url==='/api/tipsy-isle/health') return new Response('',{status:404});
        sent=JSON.parse(init.body).messages; return Response.json({choices:[{message:{content:'ok'}}]});});
    await streamLlmCompletion({source:'openai',baseUrl:'https://example.invalid',model:'relay',apiKey:'',parameters:{max_tokens:8},contextBudget:budget,
        stream:false,messages:appendRecallTail(base,[best,second]),onToken(){}});
    assert.deepEqual(sent,base.map(({role,content})=>({role,content})));
});

test('SDK recall requires both grants and exposes only bounded candidate reads', async () => {
    const manifest = {entrypoints:{main:'main.js'},permissions:['story.read','generation.pipeline'],pipeline:['memoryRecall']};
    for (const grant of manifest.permissions) assert.throws(()=>validateManifestRelationships({...manifest,permissions:manifest.permissions.filter(value=>value!==grant)}),new RegExp(grant));
    const target = {messageId:'m1',revision:'test',swipeId:'selected'};
    const guest = runInNewContext(prepare,{__tipsy_bridge__:async method=>{assert.equal(method,'story.readMessages'); return JSON.stringify({messages:[{ref:target}],nextBefore:null});}});
    const plugin = {default:{memoryRecall:async (api,input)=>{
        assert.deepEqual(Object.keys(api.story).sort(),['getMessage','readMessages']); assert.ok(!api.network && !api.storage && !api.models); assert.ok(Object.isFrozen(input));
        const page = await api.story.readMessages(); return [{target:page.messages[0].ref,start:0,length:1}];
    }}};
    assert.deepEqual(JSON.parse(await guest(plugin,'memoryRecall','{"beforeFloor":3}',JSON.stringify({hostApi:'1.2.0',settings:{}}))),[{target,start:0,length:1}]);
});
