import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
const ignored = {
    '../compatibility/helper-generation': 'stopHelperGeneration', '../plugins/native/PluginCommands': 'PluginButtons',
    '../store/workspace-store': 'stopActiveGeneration', './GenerationActivity': 'GenerationActivity', './MvuRepairPanel': 'MvuRepairPanel',
};
const result = await build({ stdin: {resolveDir: process.cwd(), loader: 'tsx', contents: `
import {createRoot} from 'react-dom/client';import {useState} from 'react';import {ConversationComposer} from './src/shell/ConversationComposer';
function Demo(){const [open,setOpen]=useState(false);return <ConversationComposer state={{isGenerating:false,helperGenerationCount:0}} activeMessages={[]} isFree={false} canPlay compactLayout toolsOpen={open} setToolsOpen={setOpen} shellParts={()=>null} draft="" scriptButtons={Array.from({length:15},(_,i)=>({id:'script'+i,name:'卡片操作'+i}))} extensionMenu={[{id:'ext',name:'扩展面板'}]} activeQuickReplies={[{set:'作者',id:7,label:'继续剧情',menu:[]}]} onOpenExtension={()=>{}}/>};createRoot(document.getElementById('root')).render(<Demo/>);` }, bundle:true, write:false, jsx:'automatic', format:'iife', define:{'process.env.NODE_ENV':'"production"'}, plugins:[{name:'fixture',setup(plugin){plugin.onResolve({filter:/.*/},args=>Object.hasOwn(ignored,args.path)||args.path==='../compatibility/runtime-client'||args.path==='./workspace-ui-actions'?{path:args.path,namespace:'mock'}:null);plugin.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:args.path==='../compatibility/runtime-client'?'export const commandCompatibilityRuntime=(...params)=>window.lastCall=params':args.path==='./workspace-ui-actions'?'export const runUiAction=(_name,run)=>run()':`export const ${ignored[args.path]}=()=>null` }));}}] });
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL||'msedge',headless:true});
try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.setContent('<meta charset="utf-8"><div id="root"></div>');
    await page.addStyleTag({content:await readFile('src/reading-ui.css','utf8')});
    await page.addScriptTag({content:result.outputFiles[0].text});
    const strip=page.getByRole('group',{name:'快捷功能'});
    assert.ok(await page.locator('#ttm-composer-tools').isHidden());
    await strip.getByRole('button',{name:'扩展面板'}).click();assert.deepEqual(await page.evaluate(()=>window.lastCall),['extensionMenu',['ext'],true]);
    for (const width of [390,1280]) {
        await page.setViewportSize({width,height:844});
        await strip.getByRole('button',{name:'继续剧情'}).click();assert.deepEqual(await page.evaluate(()=>window.lastCall),['quickReply',['作者',7],true]);
        const measure=await strip.evaluate(el=>({width:el.clientWidth,total:el.scrollWidth,top:el.getBoundingClientRect().bottom,input:document.querySelector('textarea').getBoundingClientRect().top,overflow:document.documentElement.scrollWidth-innerWidth}));
        assert.ok(measure.top<=measure.input && measure.overflow<=1);if(width===390)assert.ok(measure.total>measure.width);
        await strip.getByRole('button',{name:'卡片操作14'}).click();assert.deepEqual(await page.evaluate(()=>window.lastCall),['scriptButton',['script14'],true]);
        if(width===390)await page.screenshot({path:'.runtime/shortcuts-mobile.png',clip:{x:0,y:0,width:390,height:210}});
    }
    console.log('Passed: mobile/desktop composer actions, horizontal overflow, direct activation with More closed.');
    const dialogBundle=await build({entryPoints:['src/plugins/native/confirm-film-removal.ts'],bundle:true,write:false,format:'iife',globalName:'filmConfirmation'});
    await page.addScriptTag({content:dialogBundle.outputFiles[0].text});
    for(const label of ['取消','删除']) {
        await page.evaluate(()=>{window.result=window.filmConfirmation.confirmFilmRemoval();});
        await page.getByRole('dialog',{name:'删除这张插图？'}).getByRole('button',{name:label,exact:true}).click();
        assert.equal(await page.evaluate(()=>window.result),label==='删除');
    }
    console.log('Passed: host confirmation cancels or confirms removal.');
}finally{await browser.close();}
