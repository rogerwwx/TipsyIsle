import { useEffect, useRef, useState } from 'react';
import { loadMedia } from './media';

export function FilmThumbnail({owner,id,label}:{owner:string;id?:string;label:string}) {
    const mount=useRef<HTMLSpanElement>(null),[url,setUrl]=useState('');
    useEffect(()=>{
        setUrl(''); if(!id || !mount.current)return;
        let active=true,objectUrl='';
        const observer=new IntersectionObserver(entries=>{
            if(!entries.some(entry=>entry.isIntersecting))return;
            observer.disconnect(); void loadMedia(owner,id).then(({blob})=>{
                if(active && /^image\/(png|jpeg|webp)$/.test(blob.type)){objectUrl=URL.createObjectURL(blob);setUrl(objectUrl);}
            }).catch(()=>{});
        },{rootMargin:'160px'});
        observer.observe(mount.current);return ()=>{active=false;observer.disconnect();if(objectUrl)URL.revokeObjectURL(objectUrl);};
    },[owner,id]);
    return <span className="ls-thumbnail" ref={mount}>{url && <img key={url} src={url} alt={label} onLoad={event=>{event.currentTarget.dataset.loaded='true';}}/>}</span>;
}
