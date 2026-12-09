import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const browser = [process.env.CHROME_BIN,'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','/usr/bin/chromium','/usr/bin/google-chrome'].find(bin => bin && existsSync(bin));
test('ledger opens, saves a fact and pins it on desktop and narrow-screen layouts', {skip:!browser}, async () => {
    const dir = await mkdtemp(path.join(tmpdir(),'tipsy-ledger-ui-'));
    try {
        const result = await build({ stdin: { resolveDir:process.cwd(),loader:'tsx',contents:`
            import {createRoot} from 'react-dom/client'; import {SceneMemoryControls} from './src/shell/SceneMemoryControls';
            import {workspaceStore} from './src/store/workspace/state'; import {platformStorage} from './src/core/platform-bridge';
            import {schemaRegistryStore} from './src/registry/schema-registry';
            import {BUILTIN_THEME_PRESETS} from './src/theme/theme-engine';
            import {scenePath} from './src/store/workspace/scene-memory'; import {freezeScene} from './src/pipeline/scene-arcs'; import {nextVolume} from './src/pipeline/volume-summary';
            platformStorage.saveSnapshots=async()=>{}; schemaRegistryStore.setState(state=>{state.values['memory.auto']=false;state.values['sampler.tokenizer']='estimate';state.values['api.context_window']=4096;state.values['sampler.max_tokens']=64;});
            const rows=Array.from({length:5},(_,floor)=>({id:'ui'+floor,role:'assistant',floor,content:'船来了。进港。',parentId:floor?'ui'+(floor-1):null,swipes:['船来了。进港。'],activeSwipeIndex:0,speakerName:'岛民'}));
            rows[4].content+='测试'.repeat(4000);workspaceStore.setState({activeChatId:'ui',activeLeafId:'ui4',messages:rows});
            const route=scenePath().branchId, arcs=[]; for(let floor=0;floor<4;floor++)arcs.push(freezeScene({toFloor:floor+1,storyTime:'第'+(floor+1)+'天',location:'港口',participants:['岛民'],summary:'岛民在港口会合。',verbatimQuotes:['船来了。','进港。'].map(quote=>({quote,speaker:'岛民',floor:floor+1}))},rows.slice(floor),route,arcs.at(-1)?.id??null));
            const anchor=floor=>({floor,messageId:'ui'+(floor-1),storyTime:floor===3?'海历三年四月六日清晨、港外潮水退去后，钟楼敲响第三声时，船队在晨雾中抵达旧港口':'第'+floor+'日'});
            for(const [index,statement] of ['暂不信任','约定合作','互为盟友','未关联的旧约定'].entries()){
                const end=index!==2;arcs[index].factChanges=[{kind:'add',fact:{id:'f'+index,category:'relationship',entities:['岛民','船长'],statement,status:'active',validFrom:anchor(index+1),...(index===1||index===2?{supersedes:'f'+(index-1)}:{})}}];
                if(end)arcs[index].factChanges.push({kind:'close',id:'f'+index,status:'superseded',until:{...anchor(Math.min(index+2,4)),reason:'新的约定'}});
            }
            const volume=nextVolume(arcs,[],[],10,text=>text.length); workspaceStore.setState(draft=>{arcs.forEach((arc,index)=>{draft.messages[index].sceneArcs=[arc]});draft.messages[3].volumes=[volume]});
            const dark=location.hash==='#dark',theme=BUILTIN_THEME_PRESETS[dark?1:0].tokens,root=document.documentElement;root.dataset.colorScheme=dark?'dark':'light';for(const [name,value] of Object.entries({'bg-surface':theme.bgSurface,'bg-primary':theme.bgPrimary,'text-primary':theme.textPrimary,'text-muted':theme.textMuted,accent:theme.accentColor}))root.style.setProperty('--ti-'+name,value);
            const mobile=innerWidth<700; createRoot(document.querySelector('main')).render(<SceneMemoryControls mobile={mobile} capsule={mobile}/>);
            const tick=()=>new Promise(done=>setTimeout(done,40));
            const button=label=>[...document.querySelectorAll('button')].find(node=>node.textContent===label || node.firstChild?.textContent===label);
            function pseudoCenter(element){const style=getComputedStyle(element,'::before');const borders=parseFloat(style.borderLeftWidth)+parseFloat(style.borderRightWidth);const width=parseFloat(style.width)+(style.boxSizing==='border-box'?0:borders);return element.getBoundingClientRect().left+parseFloat(getComputedStyle(element).borderLeftWidth)+parseFloat(style.left)+new DOMMatrix(style.transform).m41+width/2;}
            async function run(){await tick();(mobile?document.querySelector('.ttm-ledger-entry[data-high=true]'):button('记忆账本')).click();await tick();const gauge=document.querySelector('[role=meter]'), toggle=document.querySelector('[role=switch]'); if(gauge?.dataset.overflow!=='true'||gauge.firstChild.style.width!=='100%'||[...gauge.querySelectorAll('i')].map(item=>item.style.left).join()!=='45%,75%'||!toggle)throw Error('missing overflow gauge or switch');toggle.click();await tick();if(!toggle.checked)throw Error('switch did not toggle');const summary=document.querySelector('dialog details summary'); if(!summary?.textContent.includes('第 1 卷')||!summary.textContent.includes('#1–4'))throw Error('missing volume');
              const badge=summary.querySelector('b'),defaultBadge=getComputedStyle(badge).backgroundColor;summary.click();if(summary.parentElement.querySelectorAll('.ttm-chronicle details').length!==4)throw Error('missing nested chapters');if(getComputedStyle(badge).backgroundColor===defaultBadge || getComputedStyle(badge).boxShadow==='none')throw Error('open volume badge lacks contrast');
              for(const animation of summary.closest('dialog').getAnimations())animation.finish();
              for(const chapter of document.querySelectorAll('.ttm-chronicle > .ttm-chapter')){const offset=pseudoCenter(chapter)-pseudoCenter(chapter.parentElement);if(!(Math.abs(offset)<.1))throw Error('chapter node is off the rail: '+offset);}
              button('事实与伏笔').click();await tick();const tools=document.querySelector('.ttm-fact-tools');if([...tools.querySelectorAll('select,button')].some(element=>getComputedStyle(element).height!=='34px'))throw Error('unequal fact tool heights');
              const time=[...document.querySelectorAll('.ttm-fact-meta small')].find(element=>element.textContent.includes('海历'));if(!time)throw Error('missing long fact timestamp');const range=document.createRange();range.selectNodeContents(time);const textBounds=range.getBoundingClientRect();if(mobile && (textBounds.height<=parseFloat(getComputedStyle(time).lineHeight) || Math.abs(textBounds.left-time.parentElement.getBoundingClientRect().left)>1 || getComputedStyle(time).textAlign!=='start'))throw Error('wrapped fact timestamp is not left-aligned');
              button('新增事实').click();await tick();
              const form=document.querySelector('form'); for(const [name,value] of Object.entries({time:'次日',names:'岛民',body:'明早会合'}))form.elements[name].value=value;
              form.requestSubmit();await tick();button('钉选').click();await tick(); const dialog=document.querySelector('dialog');
              if(!button('取消钉选') || !dialog.innerText.includes('明早会合') || dialog.dataset.dialogSurface!==(mobile?'sheet':'dialog') || dialog.scrollWidth>dialog.clientWidth+1)throw Error('layout or edit failed');
              const select=dialog.querySelector('.ttm-fact-tools select');select.value='已演进';select.dispatchEvent(new Event('change',{bubbles:true}));await tick();const evolution=dialog.querySelector('.ttm-evolution[open]');if(evolution?.querySelectorAll('.ttm-old-fact').length!==2||!dialog.querySelector('.ttm-orphans')||!evolution.parentElement.textContent.includes('互为盟友'))throw Error('broken fact chain');if(dialog.getBoundingClientRect().right>innerWidth+1 || dialog.scrollWidth>dialog.clientWidth+1 || dialog.querySelector('.ttm-ledger').scrollWidth>dialog.querySelector('.ttm-ledger').clientWidth+1)throw Error('horizontal overflow');(parent.document.body).dataset.result=mobile?'phone':'desktop';} run().catch(error=>(parent.document.body).dataset.error=error.message);
        `},outfile:path.join(dir,'fixture.js'),bundle:true,format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},loader:{'.css':'empty'},plugins:[{name:'raw',setup(builder){
            builder.onResolve({filter:/\?raw$/},args=>({path:args.path,namespace:'unused'}));builder.onLoad({filter:/.*/,namespace:'unused'},()=>({contents:'export default ""'}));
        }}] });
        assert.ok(!result.errors.length);
        const css = (await Promise.all(['src/reading-ui.css','src/shell/chat-selection.css','src/shell/scene-ledger.css'].map(file=>readFile(file,'utf8')))).join('\n');
        const file = path.join(dir,'panel.html'); await writeFile(file,`<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><main></main><script src="fixture.js"></script>`);
        for (const [width,expected] of [[1100,'desktop'],[390,'phone']]) for(const scheme of ['light','dark']) {
            const frame=path.join(dir,'viewport.html');await writeFile(frame,`<body style="margin:0"><iframe style="width:${width}px;height:800px;border:0" src="panel.html#${scheme}"></iframe>`);
            const { stdout } = await promisify(execFile)(browser,['--headless','--disable-gpu','--allow-file-access-from-files','--no-first-run','--disable-extensions',`--user-data-dir=${path.join(dir,expected)}`,`--window-size=${width},800`,'--virtual-time-budget=4500',...(process.env.TIPSY_LEDGER_SCREENSHOTS?[`--screenshot=${path.join(process.env.TIPSY_LEDGER_SCREENSHOTS,expected+'-'+scheme+'.png')}`]:[]),'--dump-dom',pathToFileURL(frame).href],{windowsHide:true,timeout:45000,maxBuffer:3e6});
            assert.equal(/<body[^>]*data-result="([^"]+)"/.exec(stdout)?.[1],expected,/<body[^>]*>/.exec(stdout)?.[0]);
        }
    } finally { await rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:150}); }
});
