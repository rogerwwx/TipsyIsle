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
        const before=stage.getBoundingClientRect().height;
        expanded=!expanded; paint();
        const after=stage.getBoundingClientRect().height;
        if (!doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) stage.animate?.([{height:`${before}px`,overflow:'clip'},{height:`${after}px`,overflow:'clip'}],{duration:240,easing:'ease-out'});
    });
    toolbar.append(previous,count,next,toggle); stage.append(toolbar,cards); root.append(style,stage);
    function paint() {
        stage.className=expanded?'stage list':'stage';
        const index=keys.indexOf(selected);
        count.textContent=`镜 ${index+1} / ${keys.length}`;
        toggle.textContent=expanded?'收起为叠片':'展开全部'; toggle.title=toggle.textContent; toggle.setAttribute('aria-label',toggle.textContent); toggle.setAttribute('aria-expanded',String(expanded));
        keys.forEach((key,position)=>{
            const {card,edge,slot}=entries.get(key)!;
            const depth=(position-index+keys.length)%keys.length;
            card.hidden=!expanded && depth>3; edge.hidden=expanded || !depth;
            card.style.zIndex=String(expanded?0:4-Math.min(depth,4));
            card.style.setProperty('--angle',`${[0,5,10,14][Math.min(3,depth)]}deg`); card.style.setProperty('--offset',`${Math.min(3,depth)*1.3}%`);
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
