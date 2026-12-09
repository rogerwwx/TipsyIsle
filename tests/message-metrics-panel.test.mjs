import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const browser = [process.env.CHROME_BIN, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome'].find(bin => bin && existsSync(bin));
test('phone-width metrics show real/absent cache and open details in day and night themes', {skip:!browser}, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'tipsy-metrics-'));
    try {
        await build({stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
            import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';
            import {MessageMetricsBar} from './src/shell/MessageMetricsBar';
            const node=metrics=>({role:'assistant',floor:1,activeSwipeIndex:0,extra:{tipsy_metrics:{0:{durationMs:98000,outputTokens:4100,...metrics}}}});
            for(const scheme of ['light','dark']) {
                document.documentElement.dataset.colorScheme=scheme;
                const main=document.querySelector('main'),root=createRoot(main);
                flushSync(()=>root.render(<><MessageMetricsBar node={node({promptTokens:100,cachedTokens:92,cacheWriteTokens:2,isEstimated:false})}/><MessageMetricsBar node={node({})}/></>));
                const [real,old]=main.querySelectorAll('summary');real.click();
                if(!real.parentElement.open || !real.innerText.includes('92%') || real.innerText.includes('~') || !old.innerText.includes('~4.1k') || old.innerText.includes('%')) throw Error('incorrect capsule');
                if(!real.parentElement.innerText.includes('92 (92%)') || !real.parentElement.innerText.includes('输出 Token（实测）')) throw Error('missing details');
                if(main.scrollWidth>main.clientWidth || main.querySelector('dl').scrollWidth>main.clientWidth || real.offsetHeight>26) throw Error('overflow');
                root.unmount();
            }
            document.body.dataset.test='passed';`},outfile:path.join(dir,'metrics.js'),bundle:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
        const css = await readFile('src/reading-ui.css','utf8');
        const file = path.join(dir,'index.html');
        await writeFile(file,`<meta charset="utf-8"><style>${css}main{width:268px}</style><body><main></main><script src="metrics.js"></script>`);
        const {stdout} = await promisify(execFile)(browser,['--headless','--disable-gpu','--no-first-run','--disable-extensions',`--user-data-dir=${path.join(dir,'profile')}`,'--window-size=320,720','--dump-dom',pathToFileURL(file).href],{windowsHide:true,timeout:45000,maxBuffer:2e6});
        assert.match(stdout, /<body data-test="passed">/);
    } finally { await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150}); }
});
