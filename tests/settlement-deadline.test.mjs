import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const bundle = await build({ entryPoints: ['src/compatibility/runtime-client.ts'], bundle: true, write: false, format: 'iife', globalName: 'client', platform: 'browser', define: { 'process.env.NODE_ENV': '"test"' } });
async function connection(fastGuard = false) {
    const win = new EventTarget(), document = new EventTarget(), posted = [], timers = new Map(), calls = [];
    let now = 0, sequence = 0;
    const tick = ms => {
        const end = now + ms;
        for (;;) {
            const next = [...timers].sort((left, right) => left[1].at - right[1].at)[0];
            if (!next || next[1].at > end) break;
            now = next[1].at; timers.delete(next[0]); next[1].run();
        }
        now = end;
    };
    const context = vm.createContext({ window: win, document, console, crypto: webcrypto, TextEncoder, AbortController, Event, CustomEvent, queueMicrotask, performance: { now: () => now }, Date, localStorage: { getItem: () => null, setItem() {} },
        setTimeout(run, delay) { const id = ++sequence; timers.set(id, { at: now + delay, run }); return id; }, clearTimeout: id => timers.delete(id) });
    vm.runInContext(bundle.outputFiles[0].text, context);
    const api = context.client, peer = { postMessage: value => posted.push(value) };
    const snapshot = { session: 'test', revision: 1, messages: [], scopes: {}, assetCatalog: {}, extensions: {extensions:[]}, branchEpoch: 0 };
    let snapshots = 0;
    api.installCompatibilityHost({ session: () => 'test', scripts: () => [], snapshot: () => { snapshots++; return snapshot; }, ...(fastGuard && { branchEpoch: () => snapshot.branchEpoch }), request(method, params, signal) { calls.push({method, signal}); } });
    api.connectCompatibilityFrame(peer, 'test');
    const send = data => win.dispatchEvent(Object.assign(new Event('message'), { data, source: peer, origin: 'http://127.0.0.1:5181' }));
    send({kind:'compat:hello',documentId:'one'});
    const token = posted.find(packet => packet.kind === 'compat:binding').token;
    const deliver = data => send({ ...data, token });
    deliver({kind:'compat:ready'}); deliver({kind:'compat:startup-complete'});
    const result = api.commandCompatibilityRuntime('settle').then(() => 'ok', error => error.name);
    await new Promise(resolve => setImmediate(resolve));
    const id = posted.find(packet => packet.kind === 'compat:command').id;
    deliver({kind:'compat:settle-start', id});
    const progress = async settleId => { deliver({kind:'compat:request', settleId, id: ++sequence, method:'worldbook.read', session:'test', branchEpoch:0}); await new Promise(resolve => setImmediate(resolve)); };
    return { tick, deliver, id, progress, result, calls, posted, snapshot, snapshots: () => snapshots };
}
test('a route guard reads the live epoch without projecting history and still rejects stale requests', async () => {
    const run = await connection(true);
    const before = run.snapshots();
    await run.progress(run.id);
    assert.equal(run.snapshots() - before, 1);
    const count = run.calls.length;
    run.snapshot.branchEpoch++;
    await run.progress(run.id);
    assert.equal(run.snapshots() - before, 1);
    assert.equal(run.calls.length, count);
    assert.match(run.posted.at(-1).error, /路线已切换/);
    assert.equal(run.posted.at(-1).delta, undefined);
    run.deliver({kind:'compat:result', id:run.id});
    assert.equal(await run.result, 'ok');
});
test('settlement only renews for its own work and rejects late traffic after idle timeout', async () => {
    const run = await connection();
    run.tick(80000); await run.progress(run.id);
    run.tick(80000); await run.progress(run.id + 1);
    run.tick(10001);
    assert.equal(await run.result, 'TimeoutError');
    assert.ok(run.calls.find(call => call.method === 'worldbook.read').signal.aborted);
    const count = run.calls.length;
    await run.progress(run.id); run.deliver({kind:'compat:result', id:run.id});
    assert.equal(run.calls.length, count);
});
test('settlement with continuing progress still has an absolute deadline', async () => {
    const run = await connection();
    for (let index = 0; index < 9; index++) { run.tick(60000); await run.progress(run.id); }
    run.tick(60000);
    assert.equal(await run.result, 'TimeoutError');
});
