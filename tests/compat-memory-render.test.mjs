import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
    DEFAULT_HELPER_RENDER_DEPTH,
    effectiveHelperRenderDepth,
    helperRenderDepth,
    preloadsMessageHtml,
} from '../src/compatibility/render-settings.ts';
import { createAvatarUrlCache, decodeImageDataUrl } from '../src/compatibility/avatar-cache.ts';

test('render-settings defaults to latest 5 floors plus opening floor 0 and supports explicit depth overrides', () => {
    assert.equal(DEFAULT_HELPER_RENDER_DEPTH, 5);
    assert.equal(helperRenderDepth(undefined), 0);
    assert.equal(helperRenderDepth(-3), 0);
    assert.equal(helperRenderDepth('5.9'), 5);
    assert.equal(effectiveHelperRenderDepth(0), 5);
    assert.equal(effectiveHelperRenderDepth(8), 8);

    // 481-floor chat with auto depth (0 -> 5): floor 0 + floors 476..480 are in render window.
    assert.equal(preloadsMessageHtml(0, 481, 0), true);
    assert.equal(preloadsMessageHtml(1, 481, 0), false);
    assert.equal(preloadsMessageHtml(144, 481, 0), false);
    assert.equal(preloadsMessageHtml(475, 481, 0), false);
    assert.equal(preloadsMessageHtml(476, 481, 0), true);
    assert.equal(preloadsMessageHtml(480, 481, 0), true);

    // Explicit depth 3: floor 0 + floors 478..480.
    assert.equal(preloadsMessageHtml(477, 481, 3), false);
    assert.equal(preloadsMessageHtml(478, 481, 3), true);
});

test('avatar-cache deduplicates data:image URLs into one reusable Blob URL and revokes on prune/clear', () => {
    const sampleDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const blob = decodeImageDataUrl(sampleDataUrl);
    assert.ok(blob instanceof Blob);
    assert.equal(blob.type, 'image/png');
    assert.ok(blob.size > 0);

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    let seq = 0;
    const created = [];
    const revoked = [];
    URL.createObjectURL = () => {
        const url = `blob:http://127.0.0.1:5181/mock-${++seq}`;
        created.push(url);
        return url;
    };
    URL.revokeObjectURL = (url) => { revoked.push(url); };

    try {
        const cache = createAvatarUrlCache();
        assert.equal(cache.resolve(undefined), undefined);
        assert.equal(cache.resolve('default.png'), undefined);
        assert.equal(cache.resolve('/assets/a.png'), '/assets/a.png');

        const first = cache.resolve(sampleDataUrl);
        assert.equal(first, 'blob:http://127.0.0.1:5181/mock-1');
        // Simulating 241 message avatars referencing the same base64 string creates only 1 Blob URL.
        for (let i = 0; i < 240; i++) {
            assert.equal(cache.resolve(sampleDataUrl), first);
        }
        assert.equal(created.length, 1);

        // Pruning while still active keeps the URL.
        cache.prune([sampleDataUrl]);
        assert.equal(revoked.length, 0);

        // Pruning after switching character revokes the old Blob URL.
        cache.prune(['/assets/other.png']);
        assert.deepEqual(revoked, [first]);

        // Re-resolving creates a fresh URL and clear() revokes it.
        const second = cache.resolve(sampleDataUrl);
        assert.equal(second, 'blob:http://127.0.0.1:5181/mock-2');
        cache.clear();
        assert.deepEqual(revoked, [first, second]);
    } finally {
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
    }
});

test('compat memory and render-depth invariants hold across host, runtime-client, and frame-entry', async () => {
    const [workspaceHost, runtimeClient, frameEntry, promptSrc, messageDisplaySrc] = await Promise.all([
        fs.readFile(new URL('../src/compatibility/workspace-host.ts', import.meta.url), 'utf8'),
        fs.readFile(new URL('../src/compatibility/runtime-client.ts', import.meta.url), 'utf8'),
        fs.readFile(new URL('../src/compatibility/frame-entry.ts', import.meta.url), 'utf8'),
        fs.readFile(new URL('../src/store/workspace/prompt.ts', import.meta.url), 'utf8'),
        fs.readFile(new URL('../src/store/workspace/message-display.ts', import.meta.url), 'utf8'),
    ]);

    // 1. workspace-host only preformats messages inside render depth / streaming, and excludes chat/global vars for out-of-depth floors.
    assert.match(workspaceHost, /const shouldPreformat = preloadsMessageHtml\(node\.floor, activeMessages\.length, renderDepth\)/);
    assert.match(workspaceHost, /: \[false, routeCount, messageVariables, content\]/);
    assert.match(workspaceHost, /const formatted = shouldPreformat \? formatMessageForDisplay\(node\) : undefined/);

    // 2. runtime-client separates variable sync from full message resend so runtime.sync does not clone all historical messages.
    assert.match(runtimeClient, /function deltaSnapshot\(forceVariables = false, forceMessageSync = false\)/);
    assert.match(runtimeClient, /messages:\s*next\.messages\.filter\(message => forceMessageSync \|\| !previousMessages\.has\(message\)\)/);

    // 3. frame-entry uses bidirectional hydration/dehydration, avatar Blob URL cache, strips srcdoc on dispose, and avoids retaining startup snapshot.
    assert.doesNotMatch(frameEntry, /\bdeferredAuthorPages\b/);
    assert.doesNotMatch(frameEntry, /\bauthorPageObserver\b/);
    assert.match(frameEntry, /const historyRowObserver = new IntersectionObserver/);
    assert.match(frameEntry, /function dehydrateRow\(/);
    assert.match(frameEntry, /function hydrateRow\(/);
    assert.match(frameEntry, /frame\.removeAttribute\('srcdoc'\)/);
    assert.match(frameEntry, /avatarUrls\.resolve\(/);
    assert.match(frameEntry, /initSnapshot = undefined;/);
    // Preserve izumi-compat invariant: repaintMessageBlock still calls reconcileMessageBody(rowEl, ...) without innerHTML assignment.
    assert.match(frameEntry, /function repaintMessageBlock[\s\S]*?reconcileMessageBody\(rowEl,/);
    assert.doesNotMatch(frameEntry, /function repaintMessageBlock[\s\S]*?rowEl\.innerHTML\s*=/);

    // 4. EJS template batch & pending check respect renderDepth when depth_limit < 0.
    assert.match(promptSrc, /!preloadsMessageHtml\(node\.floor, activeMessages\.length, renderDepth\)/);
    assert.match(messageDisplaySrc, /!preloadsMessageHtml\(node\.floor, activeMessages\.length, renderDepth\)/);
});
