import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'vite';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const bundle = await build({ configFile: false, logLevel: 'error', esbuild: { jsx: 'automatic' }, worker: { format: 'es' }, build: { write: false, target: 'es2022', minify: false, rollupOptions: { input: 'tests/fixtures/settlement-browser.ts' } } });
const files = new Map(bundle.output.map(item => ['/' + item.fileName, item.code ?? item.source]));
const frameBundle = await build({ logLevel: 'error', build: { write: false, minify: false, rollupOptions: { input: 'compat.html' } } });
const frameFiles = new Map(frameBundle.output.map(item => ['/' + item.fileName, item.code ?? item.source]));
const entry = bundle.output.find(item => item.isEntry && item.facadeModuleId?.endsWith('settlement-browser.ts')).fileName;
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', headless: true });
try {
    const context = await browser.newContext();
    let modelCalls = 0;
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== '127.0.0.1') return route.abort();
        if (url.pathname.startsWith('/model/')) {
            modelCalls++;
            return route.fulfill({ json: { choices: [{ index: 0, message: { role: 'assistant', content: 'Mock reply complete.' } }] } });
        }
        if (url.pathname === '/fixture-font-awesome.css') return route.fulfill({ contentType: 'text/css', body: '.fas.fa-info::before { content: "i"; }' });
        if (url.port === '5193' && url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<body><script type="module" src="/${entry}"></script>` });
        const data = (url.port === '5193' ? files : frameFiles).get(url.pathname);
        if (!data) return route.fulfill({ status: 404, body: '' });
        return route.fulfill({ contentType: ({ '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.wasm': 'application/wasm' })[path.extname(url.pathname)] || 'application/octet-stream', body: data });
    });
    const page = await context.newPage();
    page.on('pageerror', error => console.error(error.stack));
    page.on('console', msg => { if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) console.error(msg.text().slice(0, 500)); });
    await page.addInitScript(() => { if (window !== top) return;
        window.settleReads = 0;
        window.bookReads = 0;
        window.addEventListener('message', ({ data }) => { if (data?.kind === 'compat:request' && data.method === 'worldbook.read') window.bookReads++; });
        window.addEventListener('message', ({ data }) => { if (data?.kind === 'compat:request' && data.settleId && data.method === 'worldbook.read') window.settleReads++; });
    });
    await page.goto('http://127.0.0.1:5193/');
    const ready = () => page.waitForFunction(() => window.fixture?.ready(), null, { timeout: 45000 });
    await ready();
    console.log('Original route ready');
    const originalReader = page.frames().find(frame => frame.url().includes('5181/compat.html'));
    const checkPhone = async reader => {
        assert.equal(await reader.locator('#fixture-phone').count(), 0, 'Phone must stay with its own stylesheet and event listeners');
        const phoneFrame = reader.frameLocator('iframe[id$="--test-phone"]');
        const phone = phoneFrame.locator('#fixture-phone');
        await phone.waitFor();
        assert.equal(await phone.locator('i').evaluate(icon => getComputedStyle(icon, '::before').content), '"i"');
        await phone.click();
        assert.equal(await phone.getAttribute('data-open'), 'true');
        await phone.press('Escape');
        assert.equal(await phone.getAttribute('data-open'), null);
    };
    await checkPhone(originalReader);
    const targets = await originalReader.evaluate(async () => {
        const script = document.querySelector('iframe.compat-script').contentWindow;
        const message = document.createElement('iframe');
        document.body.append(message);
        try {
            window.__compatInstall(message.contentWindow, 0, '');
            const floor = message.contentWindow;
            script.$('<style>').attr('id', 'fixture-panel-style').html('.fixture-tabs { color: red }').appendTo('head');
            script.$('<div id="fixture-mode"></div>').appendTo('body');
            const mode = script.parent.document.getElementById('fixture-mode');
            if (mode) mode.textContent = '观察模式';
            await Promise.resolve();
            script.$('<section id="fixture-workshop"><button class="fixture-tabs">切换</button></section>').appendTo('body');
            const tab = script.parent.document.getElementById('fixture-workshop')?.querySelector('.fixture-tabs');
            let clicked = false;
            script.$('#fixture-workshop .fixture-tabs').one('click', () => { clicked = true; });
            tab?.click();
            script.$(script.document.body).append('<span id="fixture-local"></span>');
            floor.$('<div id="fixture-mode">楼层内部</div>').appendTo('body');
            return { mode: mode?.textContent, clicked, style: !!document.head.querySelector('#fixture-panel-style'),
                explicitLocal: script.$('#fixture-local', script.document).length === 1 && !document.getElementById('fixture-local'),
                floorMode: floor.$('#fixture-mode').text(), floorSeesWorkshop: floor.$('#fixture-workshop').length };
        } finally {
            script.$('#fixture-panel-style, #fixture-mode, #fixture-workshop').remove();
            script.$('#fixture-local', script.document).remove();
            message.remove();
        }
    });
    assert.deepEqual(targets, { mode: '观察模式', clicked: true, style: true, explicitLocal: true, floorMode: '楼层内部', floorSeesWorkshop: 0 });
    console.log('Passed: shared role-script panels and isolated message DOM.');
    await page.evaluate(() => window.fixture.fork());
    await ready();
    console.log('Fork ready');
    const forked = await page.evaluate(() => window.fixture.state());
    assert.notEqual(forked.id, 'floor-100');
    assert.equal(forked.count, 100);
    assert.equal(forked.disabled, false);
    assert.ok(forked.startupTimings.length >= 2 && forked.startupTimings.every(detail => detail.includes('封存并确认保存') && !detail.includes('test chapter')));
    await checkPhone(page.frames().find(frame => frame.url().includes('5181/compat.html')));
    console.log('Passed: phone icons and controls on original and forked routes.');
    await page.evaluate(() => { window.reply = window.fixture.send(); });
    await page.waitForFunction(() => window.fixture.state().id !== 'floor-100' && !window.fixture.state().complete);
    const reader = page.frames().find(frame => frame.url().includes('5181/compat.html'));
    await reader.locator('[mesid="42"]').evaluate(row => { window.dispatchEvent(new Event('pointerdown')); row.scrollIntoView({block:'start'}); });
    const savedKey = 'tipsy:reading-bookmark:fixture';
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))?.messageId === 'floor-42', savedKey);
    const view = async active => page.evaluate(active => {
        const frame = document.querySelector('iframe'); frame.style.display = active ? '' : 'none';
        frame.contentWindow.postMessage({kind:'compat:view',session:'fixture',visible:true,readingActive:active,readingBookmark:JSON.parse(localStorage.getItem('tipsy:reading-bookmark:fixture'))}, 'http://127.0.0.1:5181');
    }, active);
    await view(false);
    await reader.evaluate(() => window.scrollTo(0,0));
    await view(true);
    await reader.waitForFunction(() => Math.abs(document.querySelector('[mesid="42"]').getBoundingClientRect().top) < 3);
    await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({kind:'compat:reading-jump',session:'fixture',mode:'latest-bottom'},'http://127.0.0.1:5181'));
    const atLast = () => Math.abs(document.querySelector('#chat > article:last-of-type').getBoundingClientRect().bottom - innerHeight) < 3;
    await reader.waitForFunction(atLast);
    await reader.locator('[mesid="43"]').evaluate(row => row.style.minHeight = '2800px');
    await reader.waitForFunction(atLast);
    console.log('Passed: background-tab bookmark restoration and latest-floor jump during generation and after layout growth.');
    const reply = await page.evaluate(() => window.reply);
    const completed = await page.evaluate(() => window.fixture.state());
    console.log('reply', reply.slice(0, 40), completed);
    assert.match(reply, /Mock reply complete/);
    assert.equal(modelCalls, 1);
    assert.equal(completed.complete, true);
    assert.equal(completed.count, 101);
    assert.equal(completed.disabled, true);
    assert.equal(completed.oldCount, 100);
    assert.ok(completed.bookTimings.some(detail => detail.includes('空更新 82 次') && detail.includes('非空更新 4 次')));
    assert.ok(completed.writeTimings.some(detail => /排队 \d+ ms；处理（含保存）\d+ ms；调度与收尾 \d+ ms；返回快照与差量 \d+ ms（其中楼层检查 \d+ ms，检查 \d+ 楼次、重算 \d+ 楼次；差量整理 \d+ ms）/.test(detail)));
    assert.ok(completed.timings.some(([stage, ms]) => stage === '回复楼层' && ms >= 30000));
    await page.evaluate(() => window.fixture.original());
    await ready();
    const original = await page.evaluate(() => window.fixture.state());
    assert.equal(original.count, 100);
    assert.equal(original.disabled, false);
    await page.evaluate(() => { window.settleReads = 0; window.pendingSettle = window.fixture.settle((window.cancel = new AbortController()).signal).then(() => 'unexpected', error => error.name); });
    await page.waitForFunction(() => window.settleReads > 0, null, { timeout: 30000 });
    assert.equal(await page.evaluate(() => { window.cancel.abort(); return window.pendingSettle; }), 'AbortError');
    await page.waitForTimeout(17000);
    assert.equal((await page.evaluate(() => window.fixture.state())).disabled, false);
    await page.evaluate(() => window.fixture.mount());
    await ready();
    await page.evaluate(() => { window.bookReads = 0; window.stoppedSend = window.fixture.send('stop before model').then(() => 'completed', error => error.name); });
    await page.waitForFunction(() => window.bookReads > 0);
    assert.equal(await page.evaluate(() => { window.fixture.stop(); return window.stoppedSend; }), 'AbortError');
    await page.waitForTimeout(1500);
    assert.equal(modelCalls, 1);
    assert.equal((await page.evaluate(() => window.fixture.state())).disabled, false);
    console.log('Passed: slow settlement, branch isolation, cancellation, late write rejection.');
} finally { await browser.close(); }
