import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const packed = await build({ entryPoints: ['src/compatibility/worldbook-copy.ts'], bundle: true, format: 'esm', write: false });
const { copyHelperEntries } = await import(`data:text/javascript;base64,${Buffer.from(packed.outputFiles[0].text).toString('base64')}`);

test('worldbook updater inputs and results stay detached, including nested edits and regex keys', () => {
    const nested = { tags: ['x'] };
    const entries = [{ uid: 1, content: '大'.repeat(100000), strategy: { keys: [/hello/gi] }, extra: nested }, { uid: 2, content: '', extra: nested }];
    const first = copyHelperEntries(entries);
    assert.deepEqual(first, structuredClone(entries));
    assert.deepEqual(Object.keys(first[0]), Object.keys(entries[0]));
    assert.equal(first[0].extra, first[1].extra);
    first[0].content = 'changed'; first[1].extra.tags.push('y'); first[0].strategy.keys[0].lastIndex = 4;
    assert.deepEqual(copyHelperEntries(entries), structuredClone(entries));
    assert.equal(entries[0].strategy.keys[0].lastIndex, 0);
    const updated = [{ ...entries[0], enabled: true }, entries[1]];
    assert.deepEqual(copyHelperEntries(updated), structuredClone(updated));
    const odd = [{ content: { old: 'format' } }];
    assert.notEqual(copyHelperEntries(odd)[0].content, odd[0].content);
});

test('plain worldbook copies preserve aliases, cycles, property order and independent mutable results', () => {
    const extra = { nested: [{ value: 1 }] };
    extra.self = extra;
    const entries = [{ uid: 2, extra, content: 'body' }, { uid: 1, content: '', extra }];
    const first = copyHelperEntries(entries), second = copyHelperEntries(entries);
    assert.deepEqual(first, structuredClone(entries));
    assert.deepEqual(Object.keys(first[0]), Object.keys(entries[0]));
    first[0].extra.nested[0].value++;
    assert.equal(first[1].extra.self.nested[0].value, 2);
    assert.equal(second[0].extra.nested[0].value, 1);
    assert.equal(extra.nested[0].value, 1);
});
