export function photoGroups<T extends { key:string; sceneGroup?:string }>(items:T[]) {
    const groups = new Map<string,T[]>();
    for (const item of items) {
        const key = item.sceneGroup ?? item.key;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(item);
    }
    return [...groups.values()];
}

export function createPhotoStack(doc:Document, list:boolean) {
    const host = doc.createElement('div');
    const root = host.attachShadow({mode:'closed'});
    const style = doc.createElement('style');
    style.textContent = `:host{display:block;max-width:100%;min-width:0;margin:.75em 0;box-sizing:border-box;text-indent:0;--ti-stack-ratio:3 / 2}
    *,*:before,*:after{box-sizing:border-box}.stage{position:relative;isolation:isolate;padding:5% 18% 17% 3%;touch-action:pan-y pinch-zoom}.cards{display:grid;min-width:0}.card{grid-area:1/1;position:relative;min-width:0;aspect-ratio:3/2;align-self:start;transform-origin:18% 95%;transform:translate(var(--offset),0) rotate(var(--angle));transition:transform .25s ease-out;box-shadow:0 7px 17px -9px #100d0ac9;border:1px solid #aa9981;border-radius:10px;background:#302b27}.card[hidden]{display:none}.edge{position:absolute;inset:0;border:0;background:transparent;cursor:pointer;border-radius:inherit}.toolbar{position:absolute;z-index:8;top:6%;left:4%;display:flex;align-items:center;gap:3px;padding:1px 4px;border-radius:8px;background:#211e1bec;color:#fff5e9;font:600 12px/1.1 system-ui,sans-serif}.toolbar button{min-height:34px;min-width:28px;padding:2px 5px;color:inherit;font:inherit;border:0;background:none;cursor:pointer}.toolbar output{white-space:nowrap;font-variant-numeric:tabular-nums}.toolbar button:focus-visible,.edge:focus-visible{outline:2px solid #efc67e;outline-offset:-2px}.list{padding:0}.list .cards{gap:12px}.list .card{grid-area:auto;transform:none}.list .toolbar{position:static;width:max-content;margin:0 0 6px}.list .turn{display:none}::slotted(*){display:block;margin:0!important;width:100%;min-width:0}
    @media(hover:hover){.card:has(.edge:hover){transform:translate(calc(var(--offset) + 1.5%),0) rotate(var(--angle))}}@media(prefers-reduced-motion:reduce){.card{transition:none}}`;
    style.textContent+=`.card{border:1px solid rgba(255,255,255,.16);border-radius:10px;background:#13151a;filter:brightness(.72);transition:transform 320ms cubic-bezier(.22,1,.36,1),filter 320ms cubic-bezier(.22,1,.36,1)}.card[data-front=true],.list .card{filter:brightness(1)}.card[data-front=true]{box-shadow:0 12px 28px rgba(0,0,0,.55)}.toolbar{height:32px;border:1px solid rgba(255,255,255,.16);border-radius:999px;background:#13151a;color:#f2f4f8;backdrop-filter:blur(8px);font:600 11px/1 ui-monospace,monospace;gap:1px}.toolbar button{min-height:30px;display:inline-flex;align-items:center;justify-content:center;gap:4px}.toolbar button:last-child{border-left:1px solid #ffffff20;padding-inline:8px}.toolbar button:active{transform:scale(.96);opacity:.85;transition:transform 100ms ease-out,opacity 100ms ease-out}.toolbar button:focus-visible,.edge:focus-visible{outline-color:#f2f4f8}.card ::slotted(*){border-radius:9px;overflow:hidden}.list .toolbar{margin-left:1px}.list .card{box-shadow:none}@media(prefers-reduced-motion:reduce){.card,.toolbar button:active{transition:none;animation:none}}`;
    style.textContent+=`.stage:not(.list){padding:2.5% 3% 3.5%}.card{transform-origin:center}.stage:not(.list) .card:has(.edge:hover){transform:translateX(var(--offset)) rotate(var(--angle))}
    .toolbar{top:5%;left:5%;height:25px;padding:0 2px;background:rgba(22,25,31,.72);backdrop-filter:blur(10px);font-size:11px}.toolbar button{min-width:24px;min-height:24px;padding:0 3px}.toolbar button:last-child{padding-inline:5px}
    .card[data-moving]{animation:ti-stack-layout 300ms cubic-bezier(.22,1,.36,1)}@keyframes ti-stack-layout{from{translate:var(--slide-x) var(--slide-y);opacity:var(--slide-opacity)}to{translate:0 0;opacity:1}}@media(prefers-reduced-motion:reduce){.card[data-moving]{animation:none}}`;
    const stage = doc.createElement('section'), cards = doc.createElement('div'), toolbar = doc.createElement('div');
    cards.className='cards'; toolbar.className='toolbar'; stage.setAttribute('aria-label','同场景连续镜头');
    const button = (label:string, text:string, click:()=>void) => {
        const control=doc.createElement('button'); control.type='button'; control.title=label; control.setAttribute('aria-label',label); control.textContent=text; control.onclick=click; return control;
    };
    const entries = new Map<string,{card:HTMLElement; edge:HTMLButtonElement; slot:HTMLSlotElement}>();
    let keys:string[]=[], selected='', expanded=list, preference=list, interacted=false;
    const count = doc.createElement('output');
    function select(key:string) { selected=key; interacted=true; paint(); }
    function step(direction:number) { if(keys.length) select(keys[(keys.indexOf(selected)+keys.length+direction)%keys.length]); }
    const previous=button('上一镜','‹',()=>step(-1)), next=button('下一镜','›',()=>step(1)); previous.className=next.className='turn';
    const toggle=button('展开全部','展开全部',()=>{
        const before=new Map([...entries].filter(([,entry])=>!entry.card.hidden).map(([key,entry])=>[key,entry.card.getBoundingClientRect()]));
        for(const {card} of entries.values())delete card.dataset.moving;
        expanded=!expanded; paint();
        if (!doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches){const positions=[...entries].filter(([,entry])=>!entry.card.hidden).map(([key,{card}])=>({card,old:before.get(key),after:card.getBoundingClientRect()}));
            for(const {card,old,after} of positions){card.style.setProperty('--slide-x',`${old?old.left-after.left:0}px`);card.style.setProperty('--slide-y',`${old?old.top-after.top:8}px`);card.style.setProperty('--slide-opacity',old?'1':'0');card.dataset.moving='';}}
    });
    toolbar.append(previous,count,next,toggle); stage.append(toolbar,cards); root.append(style,stage);
    function paint() {
        stage.className=expanded?'stage list':'stage';
        const index=keys.indexOf(selected);
        count.textContent=`${String(index+1).padStart(2,'0')} / ${String(keys.length).padStart(2,'0')}`;
        count.setAttribute('aria-label',`镜 ${index+1} / ${keys.length}`);
        toggle.innerHTML=`<svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="M2 4h12M2 8h12M2 12h12"/></svg>${expanded?'收起':'展开'}`; toggle.title=expanded?'收起为叠片':'展开全部'; toggle.setAttribute('aria-label',toggle.title); toggle.setAttribute('aria-expanded',String(expanded));
        keys.forEach((key,position)=>{
            const {card,edge,slot}=entries.get(key)!;
            const depth=(position-index+keys.length)%keys.length;
            card.dataset.front=String(!depth);
            card.hidden=!expanded && depth>3; edge.hidden=expanded || !depth;
            card.style.zIndex=String(expanded?0:4-Math.min(depth,4));
            card.style.setProperty('--angle',`${[0,1.5,2,2.5][Math.min(3,depth)]}deg`); card.style.setProperty('--offset',`min(${Math.min(3,depth)*2.5}px, 1.65%)`);
            for(const el of slot.assignedElements()) (el as HTMLElement).inert=!expanded && !!depth;
            edge.setAttribute('aria-label',`切到第 ${position+1} 镜`);
        });
    }
    let start:{x:number;y:number}|undefined, suppress=false;
    stage.addEventListener('touchstart',event=>{const touch=event.touches[0]; suppress=false; start=!expanded && event.touches.length===1 ? {x:touch.clientX,y:touch.clientY}:undefined;},{passive:true});
    stage.addEventListener('touchcancel',()=>{start=undefined});
    stage.addEventListener('touchend',event=>{if(!start)return; const touch=event.changedTouches[0], horizontal=touch.clientX-start.x, vertical=touch.clientY-start.y; start=undefined;
        if(Math.abs(horizontal)>36 && Math.abs(horizontal)>1.4*Math.abs(vertical)){step(horizontal<0?1:-1);suppress=true;if(event.cancelable)event.preventDefault();}
    },{passive:false});
    stage.addEventListener('click',event=>{if(suppress){suppress=false;event.preventDefault();event.stopImmediatePropagation();}},true);
    return {host, update(items:{key:string;node:HTMLElement;ready:boolean}[], defaultList:boolean) {
        if(defaultList!==preference){expanded=defaultList;preference=defaultList;}
        keys=items.map(item=>item.key);
        for(const [key,entry] of entries) if(!keys.includes(key)){entry.card.remove();entries.delete(key);}
        if(!keys.includes(selected)) {selected=keys[0];interacted=false;}
        if(!interacted && !items.find(item=>item.key===selected)?.ready) selected=items.find(item=>item.ready)?.key ?? selected;
        items.forEach(({key,node},index)=>{
            let entry=entries.get(key);
            if(!entry){const card=doc.createElement('div'),slot=doc.createElement('slot'),edge=button('切镜','',()=>select(key));card.className='card';edge.className='edge';card.append(slot,edge);entry={card,slot,edge};entries.set(key,entry);}
            entry.slot.name=`shot-${index}`; node.slot=entry.slot.name;
            if(cards.children[index]!==entry.card)cards.insertBefore(entry.card,cards.children[index]??null);
            if(node.parentElement!==host)host.append(node);
        });paint();
    }};
}
