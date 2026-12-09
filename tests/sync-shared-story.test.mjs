import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { strFromU8, unzipSync } from 'fflate';

const code = (await build({ stdin: { resolveDir: process.cwd(), contents: `export {sameRevisionValue,sameAuthorStory} from './src/core/sync/protocol';export {unpackSyncImages} from './src/core/snapshot-codec';` }, bundle:true, platform:'node', format:'esm', write:false })).outputFiles[0].contents;
const {sameRevisionValue,sameAuthorStory,unpackSyncImages} = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

test('shared branch checkpoints are compared by value without expanding each occurrence',()=>{
    let visits=0;
    const card=()=>({get description(){visits++;return 'same story';}});
    const story=()=>{const character=card();return {messages:Array.from({length:141},(_,i)=>({id:String(i),branchStates:{s:{continuation:{character}}}}))};};
    const left=story(),right=story();
    assert.ok(sameRevisionValue(left,right));assert.ok(visits<10,`read shared card ${visits} times`);
    right.messages.at(-1).branchStates.s.continuation.character={description:'edited'};
    assert.equal(sameRevisionValue(left,right),false);
    assert.equal(sameAuthorStory(left,right),false);
    right.messages.at(-1).branchStates.s.continuation.character=right.messages[0].branchStates.s.continuation.character;
    right.messages[0].branchStates.s.continuation.nativePluginRoute={plugin:{version:2}};
    assert.equal(sameRevisionValue(left,right),false);assert.ok(sameAuthorStory(left,right));
});

test('compare independently restored story snapshots', {skip:!process.env.TIPSY_PERF_STORY}, async context=>{
    const archive=unzipSync(await readFile(process.env.TIPSY_PERF_STORY),{filter:entry=>entry.name==='story.json'});
    const load=()=>unpackSyncImages(JSON.parse(strFromU8(archive['story.json']))).chat;
    const left=load(),right=load(),start=performance.now();assert.ok(sameRevisionValue(left,right));
    context.diagnostic(`${left.messages.length} messages, equal comparison: ${Math.round(performance.now()-start)} ms`);
});
