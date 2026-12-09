import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
    CHAT_DOM_WINDOW_STEP,
    DEFAULT_HELPER_RENDER_DEPTH,
    INITIAL_CHAT_DOM_WINDOW,
    chatDomWindowCursor,
    computeChatDomWindow,
    effectiveHelperRenderDepth,
    helperRenderDepth,
    needsVueRuntime,
    preloadsMessageHtml,
} from '../src/compatibility/render-settings.ts';
import { createAvatarUrlCache, decodeImageDataUrl } from '../src/compatibility/avatar-cache.ts';
import { captureReadingBookmark } from '../src/shell/reading-bookmark.ts';
import { slimCharactersForCompat, slimPersonasForCompat } from '../src/compatibility/session-resources.ts';
import {
    MIN_INTERN_STRING_CHARS,
    clearLargeStringPool,
    internLargeString,
    internLargeStringsInPlace,
    largeStringPoolStats,
} from '../src/core/string-intern.ts';
import { templateUsesFaker } from '../src/pipeline/template-faker.ts';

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

test('needsVueRuntime and computeChatDomWindow behave accurately', () => {
    assert.equal(INITIAL_CHAT_DOM_WINDOW, 40);
    assert.equal(CHAT_DOM_WINDOW_STEP, 40);

    // Pure HTML/CSS/vanilla JS blocks skip loading full Vue browser build.
    assert.equal(needsVueRuntime('<div class="card"><img src="https://example.com/a.jpg"><script>document.querySelector(".card").onclick=()=>{}</script></div>'), false);
    // Vue blocks keep full Vue runtime.
    assert.equal(needsVueRuntime('<div id="app" v-if="ready">{{ title }}</div><script>Vue.createApp({}).mount("#app")</script>'), true);
    assert.equal(needsVueRuntime('<button @click="toggle">Toggle</button>'), true);
    assert.equal(needsVueRuntime('<div :class="activeClass"></div>'), true);
    assert.equal(needsVueRuntime('<script type="module">import { createApp } from "vue";</script>'), true);

    // DOM window keeps floor 0 + latest tail floors.
    assert.deepEqual(computeChatDomWindow(0, 40), { windowStart: 0, hiddenCount: 0 });
    assert.deepEqual(computeChatDomWindow(1, 40), { windowStart: 1, hiddenCount: 0 });
    assert.deepEqual(computeChatDomWindow(41, 40), { windowStart: 1, hiddenCount: 0 });
    assert.deepEqual(computeChatDomWindow(481, 40), { windowStart: 441, hiddenCount: 440 });
    assert.deepEqual(computeChatDomWindow(3000, 40), { windowStart: 2960, hiddenCount: 2959 });
});

test('slimCharactersForCompat and slimPersonasForCompat strip large inline Base64 from inactive entries only', () => {
    const bigBase64 = `data:image/png;base64,${'A'.repeat(24000)}`;
    const smallUrl = '/assets/small.png';
    const chars = [
        { id: 'c1', avatar: 'c1.png', name: 'Active', image: bigBase64, raw: {} },
        { id: 'c2', avatar: 'c2.png', name: 'InactiveBig', image: bigBase64, raw: {} },
        { id: 'c3', avatar: 'c3.png', name: 'InactiveUrl', image: smallUrl, raw: {} },
    ];
    const slimmedChars = slimCharactersForCompat(chars, 'c1');
    assert.equal(slimmedChars[0].image, bigBase64);
    assert.equal(slimmedChars[1].image, '');
    assert.equal(slimmedChars[2].image, smallUrl);
    // Memoized referential identity when inputs are unchanged.
    assert.equal(slimCharactersForCompat(chars, 'c1'), slimmedChars);
    // Switching active character preserves the new active card's image and strips the previous one.
    const switchedChars = slimCharactersForCompat(chars, 'c2');
    assert.equal(switchedChars[0].image, '');
    assert.equal(switchedChars[1].image, bigBase64);

    const personas = [
        { avatar_id: 'p1', name: 'Me', description: '', image: bigBase64 },
        { avatar_id: 'p2', name: 'Alt', description: '', image: bigBase64 },
    ];
    const slimmedPersonas = slimPersonasForCompat(personas, 'p1');
    assert.equal(slimmedPersonas[0].image, bigBase64);
    assert.equal(slimmedPersonas[1].image, '');
    assert.equal(slimPersonasForCompat(personas, 'p1'), slimmedPersonas);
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
    assert.match(workspaceHost, /const formatted = shouldPreformat \? formatMessageForDisplay\(node\b/);

    // 2. runtime-client separates variable sync from full message resend and slims inactive avatars.
    assert.match(runtimeClient, /function deltaSnapshot\(forceVariables = false, next = host!\.snapshot\(\), forceMessageSync = false\)/);
    assert.match(runtimeClient, /messages:\s*next\.messages\.filter\(message => forceMessageSync \|\| !previousMessages\.has\(message\)\)/);
    assert.match(runtimeClient, /slimCharactersForCompat\(/);
    assert.match(runtimeClient, /slimPersonasForCompat\(/);

    // 3. frame-entry uses bidirectional hydration/dehydration, DOM pagination window, conditional Vue, iframe LRU cap, avatar Blob URL cache, and avoids retaining startup snapshot.
    assert.doesNotMatch(frameEntry, /\bdeferredAuthorPages\b/);
    assert.doesNotMatch(frameEntry, /\bauthorPageObserver\b/);
    assert.match(frameEntry, /const historyRowObserver = new IntersectionObserver/);
    assert.match(frameEntry, /function dehydrateRow\(/);
    assert.match(frameEntry, /function hydrateRow\(/);
    assert.match(frameEntry, /computeChatDomWindow\(/);
    assert.match(frameEntry, /compat-history-gate/);
    assert.match(frameEntry, /MAX_EXPANDED_HISTORY_BLOCKS/);
    assert.match(frameEntry, /needsVueRuntime\(html\)/);
    assert.match(frameEntry, /'popover' in HTMLElement\.prototype/);
    assert.match(frameEntry, /const varsUnchanged =/);
    assert.match(frameEntry, /frame\.removeAttribute\('srcdoc'\)/);
    assert.match(frameEntry, /avatarUrls\.resolve\(/);
    assert.match(frameEntry, /initSnapshot = undefined;/);
    // Preserve izumi-compat invariant: repaintMessageBlock still calls reconcileMessageBody(rowEl, ...) without innerHTML assignment.
    assert.match(frameEntry, /function repaintMessageBlock[\s\S]*?reconcileMessageBody\(rowEl,/);
    assert.doesNotMatch(frameEntry, /function repaintMessageBlock[\s\S]*?rowEl\.innerHTML\s*=/);

    // 4. EJS template batch & pending check respect renderDepth when depth_limit < 0.
    assert.match(promptSrc, /!preloadsMessageHtml\(node\.floor, activeMessages\.length, renderDepth\)/);
    assert.match(messageDisplaySrc, /!preloadsMessageHtml\(node\.floor, activeMessages\.length, renderDepth\)/);

    // 5. frame-entry keeps buildMessageHeader & contextmenu at top level so closures never retain previous/node.formatted,
    // and interns large postMessage strings on init/delta/handoff.
    assert.match(frameEntry, /\nfunction buildMessageHeader\(/);
    assert.match(frameEntry, /\nfunction attachMessageContextMenu\(/);
    assert.doesNotMatch(frameEntry, /const buildHeader =/);
    assert.match(frameEntry, /internLargeStringsInPlace\(data\.resources\)/);
    assert.match(frameEntry, /internLargeStringsInPlace\(data\.delta\)/);

    // 6. snapshot-codec interns decoded large strings and returns mapped primitive values from mapSnapshot.
    const snapshotCodec = await fs.readFile(new URL('../src/core/snapshot-codec.ts', import.meta.url), 'utf8');
    assert.match(snapshotCodec, /if \(mapped !== value \|\| !value \|\| typeof value !== 'object'\) return mapped;/);
    assert.match(snapshotCodec, /if \(typeof item === 'string'\) return internLargeString\(item\);/);
    assert.match(snapshotCodec, /if \(value\?\.\$format !== format\) return internLargeStringsInPlace\(value\);/);
});

test('string-intern deduplicates >=4KB strings, skips transient formatted fields, and clears cleanly', () => {
    clearLargeStringPool();
    try {
        const shortStr = 'x'.repeat(100);
        assert.equal(internLargeString(shortStr), shortStr);
        assert.equal(largeStringPoolStats().entries, 0);

        const base = 'A'.repeat(MIN_INTERN_STRING_CHARS + 512);
        const clone = `${'A'.repeat(MIN_INTERN_STRING_CHARS)}${'A'.repeat(512)}`;
        const first = internLargeString(base);
        const second = internLargeString(clone);
        assert.equal(first, second);
        assert.equal(largeStringPoolStats().entries, 1);

        const formattedPayload = 'F'.repeat(MIN_INTERN_STRING_CHARS + 64);
        const graph = {
            character: { replaceString: `${'A'.repeat(MIN_INTERN_STRING_CHARS)}${'A'.repeat(512)}` },
            messages: [{ formatted: formattedPayload, content: `${'B'.repeat(MIN_INTERN_STRING_CHARS + 10)}` }],
        };
        internLargeStringsInPlace(graph);
        assert.equal(graph.character.replaceString, first);
        // 'formatted' was skipped, so only 'A...' and 'B...' are pooled (2 entries total).
        assert.equal(largeStringPoolStats().entries, 2);
    } finally {
        clearLargeStringPool();
        assert.equal(largeStringPoolStats().entries, 0);
    }
});

test('templateUsesFaker gates @faker-js/faker loading to templates referencing faker', async () => {
    assert.equal(templateUsesFaker('普通文本 <% const x = 1 + 2; %><%= x %>'), false);
    assert.equal(templateUsesFaker('<%= refaker(1) %> <%= fakerize() %>'), false);
    assert.equal(templateUsesFaker('<%= faker.person.fullName() %>'), true);
    assert.equal(templateUsesFaker('<% const name = faker.fakerZH_CN.person.fullName(); %>'), true);

    const runtimeSrc = await fs.readFile(new URL('../src/pipeline/template-runtime.ts', import.meta.url), 'utf8');
    assert.match(runtimeSrc, /templateUsesFaker\(source\)\s*\?\s*await loadTemplateFaker\(\)\s*:\s*peekTemplateFaker\(\)/);
});

test('captureReadingBookmark works across paginated DOM windows when older floors are folded', async () => {
    const total = 120;
    const messages = Array.from({ length: total }, (_, i) => ({
        id: `msg-${i}`,
        floor: i,
        swipe: '0',
    }));
    const { windowStart, hiddenCount } = computeChatDomWindow(total, INITIAL_CHAT_DOM_WINDOW);
    assert.equal(windowStart, 80);
    assert.equal(hiddenCount, 79);

    // 仅挂载第 0 楼与末尾 40 楼（80..119），模拟折叠区的 rows 为空。
    const mounted = new Map();
    const makeRow = (node, top, height) => ({
        dataset: { messageId: node.id, readingSwipe: node.swipe },
        getBoundingClientRect: () => ({ top, bottom: top + height, height, width: 600 }),
    });
    mounted.set(messages[0].id, makeRow(messages[0], -20000, 120));
    for (let i = windowStart; i < total; i++) {
        // 让第 118 楼处于视口顶部附近（top = -40, bottom = 360），第 119 楼在其下方
        const top = (i - 118) * 400 - 40;
        mounted.set(messages[i].id, makeRow(messages[i], top, 400));
    }

    // 复现旧缺陷：直接对全量 messages 二分查找会落入折叠区 undefined 并返回 undefined。
    assert.equal(
        captureReadingBookmark(0, messages.length, index => mounted.get(messages[index].id)),
        undefined,
    );

    // 修复后：通过 chatDomWindowCursor 将查找范围映射到当前已挂载的 DOM 窗口。
    const { count, sourceIndex } = chatDomWindowCursor(messages.length, INITIAL_CHAT_DOM_WINDOW);
    const mark = captureReadingBookmark(0, count, index => mounted.get(messages[sourceIndex(index)].id));
    assert.deepEqual(mark, { messageId: 'msg-118', swipeId: '0', offset: 40 });

    // 验证 frame-entry.ts 已使用 chatDomWindowCursor 并在 latest-bottom 跳转后立即同步书签。
    const frameEntry = await fs.readFile(new URL('../src/compatibility/frame-entry.ts', import.meta.url), 'utf8');
    assert.match(frameEntry, /chatDomWindowCursor\(messages\.length,\s*visibleTailCount\)/);
    assert.match(frameEntry, /publishReadingBookmark\(bookmark\)/);
});

test('startup hydration slicing, bookmark lock release, preset cache, and single-timer interning hold', async () => {
    clearLargeStringPool();
    const realSetTimeout = globalThis.setTimeout;
    let scheduledTimers = 0;
    globalThis.setTimeout = ((fn, delay, ...args) => {
        scheduledTimers += 1;
        return realSetTimeout(fn, delay, ...args);
    });
    try {
        const items = Array.from({ length: 12 }, (_, i) => `${String(i % 3).repeat(MIN_INTERN_STRING_CHARS + 32)}`);
        internLargeStringsInPlace({ items });
        assert.equal(scheduledTimers, 1);
        assert.equal(largeStringPoolStats().entries, 3);
    } finally {
        globalThis.setTimeout = realSetTimeout;
        clearLargeStringPool();
    }

    const [frameEntry, codecSrc] = await Promise.all([
        fs.readFile(new URL('../src/compatibility/frame-entry.ts', import.meta.url), 'utf8'),
        fs.readFile(new URL('../src/compatibility/chat-message-codec.ts', import.meta.url), 'utf8'),
    ]);
    assert.match(frameEntry, /const HISTORY_HYDRATION_BUDGET_MS = 8;/);
    assert.match(frameEntry, /function drainHistoryHydration\(\)/);
    assert.match(frameEntry, /const BOOKMARK_RELEASE_MAX_MS = 1600;/);
    assert.match(frameEntry, /window\.addEventListener\('pointerdown', stopRestoringBookmark, \{ capture: true, passive: true \}\)/);
    assert.match(frameEntry, /win\.addEventListener\('pointerdown', stopRestoringBookmark, \{ capture: true, passive: true \}\)/);
    assert.match(frameEntry, /function syncNativePresetState\(next: CompatSnapshot, force = false\)/);
    assert.match(frameEntry, /const rawVars = swipe === node\.activeSwipeIndex/);
    assert.match(codecSrc, /Object\.keys\(resolved\)\.length \? structuredClone\(resolved\) : \{\}/);
    assert.match(codecSrc, /topLevel && Object\.keys\(topLevel\)\.length \? structuredClone\(topLevel\) : \{\}/);
});

test('deleting a non-opening floor updates compat frame in place without bumping branchEpoch', async () => {
    const [messageEdits, workspaceHost, frameEntry] = await Promise.all([
        fs.readFile(new URL('../src/store/workspace/message-edits.ts', import.meta.url), 'utf8'),
        fs.readFile(new URL('../src/compatibility/workspace-host.ts', import.meta.url), 'utf8'),
        fs.readFile(new URL('../src/compatibility/frame-entry.ts', import.meta.url), 'utf8'),
    ]);
    assert.match(messageEdits, /const needsRuntimeReload = deletedFloor === 0[\s\S]*?if \(needsRuntimeReload\) \{[\s\S]*?branchEpoch:/);
    assert.match(messageEdits, /if \(!needsRuntimeReload\) await commandCompatibilityRuntime\('refreshRouteMemory'\);/);
    assert.match(workspaceHost, /case 'chat\.delete':[\s\S]*?return \{ reloaded: \(workspaceStore\.getState\(\)\.branchEpoch \?\? 0\) !== beforeEpoch \};/);
    assert.match(frameEntry, /const result = await request\('chat\.delete', \{ floor \}\);[\s\S]*?await emit\(events\.MESSAGE_DELETED, floor\);/);
    assert.match(frameEntry, /const floorShiftedWithFrame =/);
});
