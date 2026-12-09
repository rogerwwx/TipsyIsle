import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const mocks = {
    '../../core/native-runtime': `export const isNativeRuntime=()=>false;export const platformFetch=(url,init)=>globalThis.fetch(url,init);`,
    '../../core/platform-bridge': `export const detectRuntimeFlavor=async()=> 'browser';`,
    './connections': `export const httpEndpoint=value=>new URL(value);`,
    './media': `export const mediaLimit=20*1024*1024;`,
    './media-ref': `export const resolveReference=async(_,image)=>new Blob([image.id],{type:'image/png'});`,
};
const bundle = await build({entryPoints:['src/plugins/native/image-adapter.ts'],platform:'node',format:'esm',bundle:true,write:false,plugins:[{name:'transport-fixture',setup(plugin){
    plugin.onResolve({filter:/.*/},args=>args.importer.endsWith('image-adapter.ts') && Object.hasOwn(mocks,args.path)?{path:args.path,namespace:'mock'}:undefined);
    plugin.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mocks[args.path]}));
}}]});
const {generateImage} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);

test('Gemini and GPT Image send the same two ordered images with readable identity mapping', async context => {
    const baseUrl = 'https://images.example.test/v1', calls = [];
    const reference = id=>({source:'media',id});
    const mapping = /Reference Image 1 \(Group\): Ana is on the left; Ben is on the right/;
    const request = {kind:'image',connection:'image',prompt:'Three people at a table.',seed:3,singleSubmission:true,references:[
        {image:reference('AB'),role:'character',members:[{name:'Ana',position:'left'},{name:'Ben',position:'right'}]},
        {image:reference('C'),role:'character',subject:'Chen'},
    ]};
    context.mock.method(globalThis,'fetch',async (url,init)=>{
        calls.push({url,body:init.body});
        return Response.json(url.includes(':generateContent') ? {candidates:[{content:{parts:[{inlineData:{mimeType:'image/png',data:'AA=='}}]}}]} : {data:[{b64_json:'AA=='}]});
    });
    const connection = {baseUrl,supportsComboRef:true,maxRefImages:2};
    const signal = new AbortController().signal;
    const gemini = await generateImage({...connection,providerKind:'gemini',model:'gemini-image'},request,'owner',[],signal);
    assert.equal(calls[0].url,`${baseUrl}/models/gemini-image:generateContent`);
    const parts = JSON.parse(calls[0].body).contents[0].parts;
    assert.match(parts[0].text,mapping);
    assert.deepEqual(parts.slice(0,4).map(part=>part.inlineData ? Buffer.from(part.inlineData.data,'base64').toString() : typeof part.text),['string','AB','string','C']);
    assert.match(parts[2].text,/Chen/);
    assert.deepEqual(gemini.promptReceipt.sections.map(section=>section.text),[parts.at(-1).text,parts[0].text,parts[2].text]);
    const openai = await generateImage({...connection,providerKind:'openai',model:'gpt-image-1'},request,'owner',[],signal);
    assert.equal(calls[1].url,`${baseUrl}/images/edits`);
    assert.match(calls[1].body.get('prompt'),mapping);
    assert.match(calls[1].body.get('prompt'),/Reference Image 2 \(character\): Chen/);
    assert.deepEqual(await Promise.all(calls[1].body.getAll('image[]').map(file=>file.text())),['AB','C']);
    assert.equal(openai.promptReceipt.sections[0].text,calls[1].body.get('prompt'));
    assert.deepEqual(openai.promptReceipt.references,[{image:reference('AB'),label:'Ana + Ben · 组合图'},{image:reference('C'),label:'Chen · 单人图'}]);
    assert.equal(calls.length,2);
});
test('three single references stay labelled in the Android GPT edit and Gemini payload and receipt',async()=>{
    const actors=['NPC A','NPC B','Player'].map((name,index)=>({name,prompt:index===2?'back, silver wavy hair, navy coat, avoid facing camera':'profile',reference:{source:'media',id:`ref${index}`}}));
    for (const protocol of ['openai','gemini']) {
        const plan=await generateImage({baseUrl:'https://example.test/v1',providerKind:protocol,model:protocol==='openai'?'gpt-image-2.6':'gemini-image'}, {kind:'image',connection:'image',prompt:'At the station.',actors,singleSubmission:true}, 'owner',[],new AbortController().signal,true);
        if(protocol==='openai'){assert.deepEqual(await Promise.all(plan.body.getAll('image[]').map(file=>file.text())),['ref0','ref1','ref2']);assert.match(plan.body.get('prompt'),/Reference Image 3 \(character\): Player/);}
        else {const parts=JSON.parse(plan.body).contents[0].parts;assert.equal(parts.filter(part=>part.inlineData).length,3);assert.match(parts[4].text,/Player/);}
        assert.deepEqual(plan.receipt.references.map(ref=>ref.label),['NPC A · 单人图','NPC B · 单人图','Player · 单人图']);
    }
});

test('reference-free retry reports text only, not the rejected portrait',async context=>{
    context.mock.method(globalThis,'fetch',async url=>url.endsWith('/edits')?new Response('',{status:400}):Response.json({data:[{b64_json:'AA=='}]}));
    const {promptReceipt}=await generateImage({baseUrl:'https://images.example.test/v1',providerKind:'openai',model:'gpt-image-1'},{kind:'image',connection:'img',prompt:'Hello',actors:[{name:'Ana',prompt:'waving',reference:{source:'media',id:'a'}}]},'owner',[],new AbortController().signal);
    assert.deepEqual(promptReceipt.references,[{label:'Ana · 仅文字'}]);
});
