import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { CommandInput, Panel, PanelActionIcon, Permission, SurfaceBlock, TaskView } from '../../../packages/plugin-sdk/index.js';
import { saveExport } from '../../core/platform-files';
import { Icon } from '../../shell/Icon';
import { FilmThumbnail } from './FilmThumbnail';
import { errorMessage } from './catalog';
import type { ImagePromptReceipt } from './image-protocol';

const IsolatedLayout = lazy(() => import('./IsolatedLayout'));
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const audioTypes = new Set(['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/flac']);

function PanelSvgIcon({ name, size = 15 }: { name: PanelActionIcon | 'aperture'; size?: number }) {
    const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const };
    switch (name) {
        case 'aperture':
            return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="m14.31 8 5.74 9.94M9.69 8h11.48M7.38 12l5.74-9.94M9.69 16 3.95 6.06M14.31 16H2.83m13.79-4-5.74 9.94" /></svg>;
        case 'sparkle':
            return <svg {...common}><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9Z" /><path d="M19 3v3m1.5-1.5h-3M5 17v3m1.5-1.5h-3" /></svg>;
        case 'film':
            return <svg {...common}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 5v14M17 5v14M3 9.5h4M17 9.5h4M3 14.5h4M17 14.5h4" /></svg>;
        case 'stage':
            return <svg {...common}><rect x="3" y="4" width="18" height="14" rx="2" /><path d="M3 14l4.5-4.5 3.5 3.5 3-3 7 5M8 21h8" /></svg>;
        case 'trash':
            return <svg {...common}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>;
        case 'download':
            return <svg {...common}><path d="M12 4v11m0 0-4-4m4 4 4-4M4 19h16" /></svg>;
        case 'refresh':
            return <svg {...common}><path d="M20 11a8 8 0 0 0-14.3-4.6L4 8m0-4v4h4M4 13a8 8 0 0 0 14.3 4.6L20 16m0 4v-4h-4" /></svg>;
        case 'sliders':
            return <svg {...common}><path d="M4 7h10m4 0h2M4 12h4m4 0h8M4 17h12m4 0h0" /><circle cx="16" cy="7" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="14" cy="17" r="2" /></svg>;
    }
}

function MediaBlock({ owner, block, darkroom }: { owner: string; block: Extract<SurfaceBlock, { type: 'media' }>; darkroom: boolean }) {
    const [media, setMedia] = useState<{ blob: Blob; url: string; name: string }>();
    const [error, setError] = useState('');
    useEffect(() => {
        let active = true, url: string | undefined;
        void import('./media').then(({ loadMedia }) => loadMedia(owner, block.id)).then(({ blob, handle }) => {
            if (!active) return;
            url = URL.createObjectURL(blob); setMedia({ blob, url, name: handle.name });
        }).catch(err => { if (active) setError(errorMessage(err)); });
        return () => { active = false; if (url) URL.revokeObjectURL(url); };
    }, [owner, block.id]);

    const featured = block.featured || darkroom;
    const isImage = !!media && imageTypes.has(media.blob.type);
    const save = () => {
        if (!media) return;
        const name = (media.name || block.label).replace(/[\\/:*?"<>|]/g, '-');
        const subtype = /^\w+\/([a-z0-9]+)$/i.exec(media.blob.type)?.[1];
        void saveExport(media.blob, /\.\w{1,6}$/.test(name) ? name : `${name}.${subtype === 'mpeg' ? 'mp3' : subtype ?? 'bin'}`).catch(err => setError(errorMessage(err)));
    };

    return <figure className={`ttm-native-media${featured ? ' is-featured' : ''}`}>
        {isImage && <div className="ttm-native-media-stage">
            {featured && <img className="ttm-native-media-backdrop" src={media.url} alt="" aria-hidden="true" />}
            <img className="ttm-native-media-img" src={media.url} alt={block.label} />
            {featured && <span className="ttm-vf-corners" aria-hidden="true" />}
            {block.meta && <span className="ttm-native-media-meta">{block.meta}</span>}
        </div>}
        {media && audioTypes.has(media.blob.type) && <audio src={media.url} controls preload="metadata" aria-label={block.label} />}
        <figcaption className="ttm-native-media-footer">
            <div className="ttm-native-media-copy">
                <strong>{block.label}</strong>
                {block.caption && <small>{block.caption}</small>}
            </div>
            {media && <button type="button" className="ttm-icon-btn ttm-native-media-save" aria-label={`保存${block.label}`} title={`保存${block.label}`} onClick={save}>
                <Icon name="download" width={17} height={17} />
            </button>}
        </figcaption>
        {error && <span role="alert" className="ttm-native-error">{error}</span>}
    </figure>;
}

function ImagePromptBlock({ owner, block }: { owner: string; block: Extract<SurfaceBlock, { type: 'image-prompt' }> }) {
    const [opened, setOpened] = useState(!!block.expanded);
    const [record, setRecord] = useState<ImagePromptReceipt | null>();
    const [failed, setFailed] = useState(false);
    const [copyState, setCopyState] = useState('');
    useEffect(() => {
        if (!opened) return;
        let active = true;
        void import('./media').then(({ loadImagePrompt }) => loadImagePrompt(owner, block.id)).then(value => {
            if (active) { setRecord(value ?? null); setFailed(false); }
        }).catch(() => { if (active) setFailed(true); });
        return () => { active = false; };
    }, [owner, block.id, opened]);
    const archived = record === null && block.archived;
    const sections = record?.sections ?? (archived ? [{ label: '旧版存档 · 不是完整请求', text: archived }] : []);
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(sections.length === 1 ? sections[0].text : sections.map(({label, text}) => `${label}\n${text}`).join('\n\n'));
            setCopyState('已复制');
        } catch { setCopyState('无法访问剪贴板，请选中文字复制'); }
    };
    return <details className="ttm-native-image-prompt" open={opened} onToggle={event => setOpened(event.currentTarget.open)}>
        <summary>本图生图提示词</summary>
        {opened && <div className="ttm-native-image-prompt-body">
            {record && <p className="ttm-native-panel-subtitle">{record.model} · 发给生图服务的文字</p>}
            {failed ? <p role="status">提示词读取失败，收起后重新展开可重试。</p>
                : record === undefined ? <p role="status">正在读取提示词…</p>
                    : !sections.length ? <p role="status">{record ? '未向工作流的提示词槽注入文字。' : '这张图没有保存提示词。'}</p> : <>
                        <div className="ttm-native-image-prompt-toolbar">
                            <button type="button" className="ttm-btn-ghost" onClick={() => void copy()}><Icon name="copy" width={15} height={15} />复制提示词</button>
                            <span role="status">{copyState}</span>
                        </div>
                        {sections.map(({label,text}, index) => <section key={index}>
                            <h4>{label}</h4><pre tabIndex={0} aria-label={label}>{text}</pre>
                        </section>)}
                    </>}
        </div>}
    </details>;
}

export function ReferenceBlock({ owner, permissions, block, compact=false, disabled=false, onAction }: { owner: string; permissions: Permission[]; block: Extract<SurfaceBlock, { type: 'reference' }>; compact?:boolean; disabled?:boolean; onAction?:(action:{id:string;label:string;values:Record<string,string>})=>void }) {
    const [url, setUrl] = useState('');
    const [failed, setFailed] = useState(false);
    const figureRef = useRef<HTMLElement>(null);
    const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
    const imageKey = block.image ? JSON.stringify(block.image) : '';
    useEffect(() => {
        if (visible) return;
        const el = figureRef.current;
        if (!el || typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
        }, { rootMargin: '240px' });
        observer.observe(el);
        return () => observer.disconnect();
    }, [visible]);
    useEffect(() => {
        setUrl('');setFailed(false);
        if (!block.image || !visible) return;
        const abort = new AbortController();
        let objectUrl = '';
        const image = block.image;
        void import('./media-ref').then(({ resolveReference }) => resolveReference(owner, image, permissions, abort.signal)).then(blob => {
            if (abort.signal.aborted) return;
            objectUrl = URL.createObjectURL(blob);
            setUrl(objectUrl);
        }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
        return () => { abort.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }, [owner, permissions, imageKey, visible]);
    return <figure ref={figureRef} className="ttm-native-reference">
        <span className="ttm-native-reference-thumb" aria-hidden="true">
            {url && !failed ? <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} /> : compact ? Array.from(block.label)[0] : <Icon name="user" width={19} height={19} />}
        </span>
        <figcaption className="ttm-native-media-copy">
            <strong>{block.label}</strong>
            {!compact && <small>{failed ? '参考图不可用' : block.caption || (block.image ? '参考图' : '暂无参考图')}</small>}
        </figcaption>
        {!compact && !!block.actions?.length && onAction && <div className="ttm-native-reference-actions">{block.actions.map(action => <button type="button" className="ttm-btn-secondary" key={action.id} disabled={disabled} onClick={() => onAction(action)}>{action.label}</button>)}</div>}
    </figure>;
}

function FilmstripFrame({ owner, item, index, disabled, onSelect }: {
    owner: string;
    item: Extract<SurfaceBlock, { type: 'filmstrip' }>['items'][number];
    index: number;
    disabled: boolean;
    onSelect: () => void;
}) {
    const [url, setUrl] = useState('');
    useEffect(() => {
        let active = true, objectUrl = '';
        void import('./media').then(({ loadMedia }) => loadMedia(owner, item.id)).then(({ blob }) => {
            if (!active || !imageTypes.has(blob.type)) return;
            objectUrl = URL.createObjectURL(blob);
            setUrl(objectUrl);
        }).catch(() => {});
        return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }, [owner, item.id]);
    const indexTag = String(index + 1).padStart(2, '0');
    const content = <>
        <span className="ttm-filmstrip-thumb">
            {url ? <img src={url} alt={item.label} /> : <span className="ttm-filmstrip-empty" aria-hidden="true" />}
            <span className="ttm-filmstrip-idx">{indexTag}</span>
        </span>
        <span className="ttm-filmstrip-meta">
            <strong>{item.label}</strong>
            {item.caption && <small>{item.caption}</small>}
        </span>
    </>;
    if (item.actionId) {
        return <button type="button" className={`ttm-filmstrip-card${item.active ? ' is-active' : ''}`} disabled={disabled}
            aria-current={item.active ? 'true' : undefined} title={item.label} onClick={onSelect}>{content}</button>;
    }
    return <div className={`ttm-filmstrip-card${item.active ? ' is-active' : ''}`}>{content}</div>;
}

function FilmstripBlock({ owner, block, disabled, onSelect }: {
    owner: string;
    block: Extract<SurfaceBlock, { type: 'filmstrip' }>;
    disabled: boolean;
    onSelect: (actionId: string, item: Extract<SurfaceBlock, { type: 'filmstrip' }>['items'][number], index: number) => void;
}) {
    return <section className="ttm-native-filmstrip" aria-label={block.label || '胶片底片轨'}>
        {block.label && <header className="ttm-native-filmstrip-head"><PanelSvgIcon name="film" size={14} /><span>{block.label}</span></header>}
        <div className="ttm-native-filmstrip-rail">
            {block.items.map((item, idx) => <FilmstripFrame key={`${item.id}:${idx}`} owner={owner} item={item} index={idx} disabled={disabled}
                onSelect={() => { if (item.actionId) onSelect(item.actionId, item, idx); }} />)}
        </div>
    </section>;
}

function aspectPreviewStyle(ratioValue: string): { width: number; height: number } | null {
    const match = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(ratioValue.trim());
    if (!match) return null;
    const w = Number(match[1]), h = Number(match[2]);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
    const scale = Math.min(26 / w, 20 / h);
    return { width: Math.max(8, Math.round(w * scale)), height: Math.max(8, Math.round(h * scale)) };
}

function splitOptionLabel(raw: string): { primary: string; secondary?: string } {
    const parts = raw.split('·').map(p => p.trim()).filter(Boolean);
    if (parts.length >= 2) return { primary: parts[parts.length - 1], secondary: parts.slice(0, -1).join(' · ') };
    return { primary: raw };
}

const taskStates = { queued: '等待执行', running: '正在处理', done: '已完成', failed: '任务失败', cancelled: '已取消' } as const;
export function SurfaceTask({ owner, id, onFinished }: { owner: string; id: string; onFinished(state: TaskView['state']): void }) {
    const [view, setView] = useState<TaskView>();
    const [error, setError] = useState('');
    const [cancelling, setCancelling] = useState(false);
    const read = useRef<typeof import('./tasks')>();
    const finished = useRef(onFinished);
    finished.current = onFinished;
    useEffect(() => {
        let active = true, off: (() => void) | undefined;
        void import('./tasks').then(tasks => {
            if (!active) return;
            read.current = tasks;
            const update = () => { if (active) setView(tasks.taskView(owner, id)); };
            off = tasks.subscribeTask(owner, id, update); update();
        }).catch(err => { if (active) setError(errorMessage(err)); });
        return () => { active = false; off?.(); };
    }, [owner, id]);
    useEffect(() => {
        if (view && ['done', 'failed', 'cancelled'].includes(view.state)) finished.current(view.state);
    }, [view?.state]);
    const state = view?.state ?? 'queued', active = state === 'queued' || state === 'running';
    return <section className="ttm-native-task" aria-label="后台任务">
        <div><strong role="status">{error && !view ? '任务不可用' : taskStates[state]}</strong>{view && active && <button type="button" className="ttm-btn-ghost" disabled={cancelling} onClick={() => {
            try { read.current?.cancelTask(owner, id); setCancelling(true); } catch (err) { setError(errorMessage(err)); }
        }}>取消任务</button>}</div>
        {!error && active && <progress aria-label="任务进度" max={1} value={view?.progress} />}
        {(error || view?.error) && <span className="ttm-native-error" role="alert">{error || view?.error?.message}</span>}
        {view?.delta && <pre className="ttm-native-task-text">{view.delta.slice(-16_000)}</pre>}
    </section>;
}

function ShotReferences({owner,permissions,shot}:{owner:string;permissions:Permission[];shot:Extract<SurfaceBlock,{type:'shot-list'}>['shots'][number]}){
    const [receipt,setReceipt]=useState<ImagePromptReceipt['references']>();
    useEffect(()=>{let active=true;setReceipt(undefined);if(shot.id)void import('./media').then(({loadImagePrompt})=>loadImagePrompt(owner,shot.id!)).then(record=>{if(active)setReceipt(record?.references);}).catch(()=>{});return ()=>{active=false;};},[owner,shot.id]);
    const refs=receipt??shot.references;
    return <div className="ls-refs">{refs.length?refs.map((ref,index)=><ReferenceBlock key={index} owner={owner} permissions={permissions} block={{type:'reference',...ref}}/>):<small>{receipt?'未传参考图':shot.id?'没有留存参考图明细':'尚无生成回执'}</small>}</div>;
}
export function PluginPanel({ owner, permissions, panel, disabled, onAction }: { owner: string; permissions: Permission[]; panel: Panel; disabled: boolean; onAction(action: NonNullable<CommandInput['action']>): void | Promise<boolean | void> }) {
    const [details,setDetails]=useState<Record<string,boolean>>({});
    const [limits,setLimits]=useState<Record<number,number>>({});
    const [uploading,setUploading]=useState(false);
    const [uploadError,setUploadError]=useState('');
    const requestedPage=useRef(new Set<number>());
    const [values, setValues] = useState<Record<string, string | boolean>>(() => Object.fromEntries([...(panel.fields ?? []).map(field =>
        [field.id, field.initial ?? (field.type === 'checkbox' ? false : field.options?.[0]?.value ?? '')]), ...(panel.blocks??[]).flatMap(block=>block.type==='collection'?block.items.flatMap(item=>item.field?[[item.field,!!item.checked]]:[]):[])]));
    const update = (id: string, value: string | boolean) => setValues(current => ({ ...current, [id]: value }));
    const darkroom = panel.theme === 'darkroom';
    const busy = disabled || uploading;

    const blocks = panel.blocks?.map((block, index) => {
        if(block.type==='collection') {
            const limit=limits[index]??16, more=()=>setLimits(current=>({...current,[index]:(current[index]??16)+16}));
            const nextPage=()=>{if(!busy && block.more)onAction({id:block.more.id,values:{},state:panel.state});};
            return <section key={index} className={`np-collection np-${block.layout}`} onScroll={event=>{const el=event.currentTarget;if(el.scrollTop+el.clientHeight<el.scrollHeight-60)return;if(limit<block.items.length)more();else if(!busy && block.more && !requestedPage.current.has(index)){requestedPage.current.add(index);nextPage();}}}>{block.items.slice(0,limit).map((item,row)=>{
                const heading=<ReferenceBlock owner={owner} permissions={permissions} compact block={{type:'reference',label:item.label,image:item.image}}/>;
                if(item.field)return <label key={item.field} className="np-choice"><input type="checkbox" disabled={busy} checked={values[item.field]===true} onChange={event=>update(item.field!,event.target.checked)}/>{heading}</label>;
                const button=(action:NonNullable<typeof item.actions>[number])=><button type="button" key={action.id} disabled={busy} onClick={()=>onAction({...action,state:panel.state})}>{action.label}</button>;
                if(block.layout==='grid' && item.actions?.length===1 && !item.badge){const [action]=item.actions;return <button className="np-image-pick" type="button" key={row} title={action.label} disabled={busy} onClick={()=>onAction({...action,state:panel.state})}>{heading}</button>;}
                return <article key={row}><header>{heading}{item.badge && <small data-accent={item.accent}>{item.badge}</small>}</header>{item.caption && <p>{item.caption}</p>}{!!item.details?.length && <dl>{item.details.map(detail=><div key={detail.label}><dt>{detail.label}</dt><dd>{detail.text}</dd></div>)}</dl>}{!!item.actions?.length && <footer>{item.actions.map(button)}</footer>}</article>;
            })}{limit<block.items.length?<button type="button" onClick={more}>显示更多</button>:block.more && <button type="button" disabled={busy} onClick={nextPage}>{block.more.label}</button>}</section>;
        }
        if(block.type==='shot-list')return <section className="ls-shot-list" key={index}>
            <header className="ls-parameters ls-model"><span title={block.model}>{block.model}</span><small title={block.style}>{block.style}</small><b>{block.shots.filter(shot=>shot.id).length} / {block.shots.length} DEVELOPED</b>{block.shots.some(shot=>shot.developing) && <i className="ls-rec">REC ●</i>}</header>
            {!!block.warnings.length && <details className="ls-notes"><summary>ⓘ {block.warnings.length} 条导演说明</summary><ul>{block.warnings.map((note,index)=><li key={index}>{note}</li>)}</ul></details>}
            {!block.shots.length && <p>本轮没有分镜。</p>}
            {block.shots.map((shot,index)=><article className="ls-shot" key={index}><div className="ls-shot-head"><div className="ls-preview" data-developing={shot.developing}><FilmThumbnail owner={owner} id={shot.id} label={shot.anchor}/><code>{shot.code}</code></div><div><small className="ls-pill">{shot.status}</small><p className="ls-excerpt">{shot.anchor}</p></div></div>
                {shot.subjects?.length?<div className="ls-refs" aria-label="出镜角色">{shot.subjects.map(subject=><ReferenceBlock key={subject.id} owner={owner} permissions={permissions} block={{type:'reference',label:subject.name,image:subject.image}}/>)}</div>:<ShotReferences owner={owner} permissions={permissions} shot={shot}/>}
                <footer>{shot.actions.slice(0,3).map(action=><button type="button" key={action.id} title={action.label} aria-label={action.label} disabled={disabled} onClick={()=>onAction({...action,state:panel.state})}>{action.label.replace(/（付费）$/,'')}{action.label.endsWith('（付费）') && <sup>付费</sup>}</button>)}<button type="button" className="ls-details-toggle" aria-expanded={!!details[`${block.model}:${index}`]} onClick={()=>setDetails(old=>({...old,[`${block.model}:${index}`]:!old[`${block.model}:${index}`]}))}>详情 <Icon name="chevron" width={12} height={12}/></button></footer>
                {details[`${block.model}:${index}`] && <div className="ls-details">{shot.actions.slice(3).map(action=><button key={action.id} disabled={disabled} onClick={()=>onAction({...action,state:panel.state})}>{action.label}</button>)}{shot.subjects?.length? <ShotReferences owner={owner} permissions={permissions} shot={shot}/>:null}{shot.id && <ImagePromptBlock owner={owner} block={{type:'image-prompt',id:shot.id,archived:shot.archived}}/>}<details><summary>原始分镜 JSON</summary><pre>{shot.raw || '此镜头未留存原始分镜。'}</pre></details></div>}
            </article>)}
        </section>;
        if (block.type === 'text') return <p key={index} className="ttm-native-copy">{block.text}</p>;
        if (block.type === 'list') return <ul key={index}>{block.items.map((item, i) => <li key={i}>{item}</li>)}</ul>;
        if (block.type === 'notice') return <div key={index} className={`ttm-native-notice is-${block.tone ?? 'info'}`} role="status">{block.text}</div>;
        if (block.type === 'badges') {
            return <div key={index} className="ttm-native-badges">
                {block.items.map((badge, i) => <span key={i} className={`ttm-native-badge is-${badge.tone ?? 'default'}`}>
                    <span className="ttm-native-badge-label">{badge.label}</span>
                    {badge.value !== undefined && <strong className="ttm-native-badge-val">{badge.value}</strong>}
                </span>)}
            </div>;
        }
        if (block.type === 'filmstrip') {
            return <FilmstripBlock key={`filmstrip:${index}`} owner={owner} block={block} disabled={disabled}
                onSelect={(actionId, item, idx) => !disabled && onAction({ id: actionId, values: { ...values, value: item.value ?? String(idx), index: String(idx) }, state: panel.state })} />;
        }
        if (block.type === 'media') return <MediaBlock key={`${index}:${block.id}`} owner={owner} block={block} darkroom={darkroom} />;
        if (block.type === 'image-prompt') return <ImagePromptBlock key={`prompt:${owner}:${block.id}`} owner={owner} block={block} />;
        if (block.type === 'reference') return <ReferenceBlock key={index} owner={owner} permissions={permissions} block={block} disabled={busy} onAction={action => onAction({ ...action, state: panel.state })} />;
        return <div className="ttm-native-table" key={index} tabIndex={0}>
            <table><thead><tr>{block.columns.map((label, i) => <th key={i} scope="col">{label}</th>)}</tr></thead>
                <tbody>{block.rows.map((row, i) => <tr key={i}>{block.columns.map((_, j) => <td key={j}>{row[j]}</td>)}</tr>)}</tbody></table>
        </div>;
    });

    return <div className={`ttm-native-panel-content${panel.theme ? ` is-theme-${panel.theme}` : ''}`}>
        {(panel.eyebrow || panel.subtitle) && <header className="ttm-native-panel-hero">
            <div className="ttm-native-panel-hero-top">
                {panel.eyebrow && <span className="ttm-native-panel-eyebrow">
                    {darkroom && <PanelSvgIcon name="aperture" size={14} />}
                    <span>{panel.eyebrow}</span>
                </span>}
                {darkroom && <span className="ttm-native-sprockets" aria-hidden="true" />}
            </div>
            {panel.subtitle && <p className="ttm-native-panel-subtitle">{panel.subtitle}</p>}
        </header>}
        {blocks}
        {panel.layout && <Suspense fallback={<p role="status" className="ttm-settings-note">正在打开界面…</p>}>
            <IsolatedLayout layout={panel.layout} title={panel.title} disabled={disabled} onAction={(id, actionValues) => onAction({ id, values: actionValues, state: panel.state })} />
        </Suspense>}
        <form onSubmit={event => {
            event.preventDefault();
            const action = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
            if (!action || busy) return;
            void onAction({ id: action.value, values, state: panel.state });
        }}>
            {panel.fields?.map(field => {
                if (field.type === 'select' && (field.variant === 'aspect' || field.variant === 'chips') && field.options?.length) {
                    const current = String(values[field.id] ?? '');
                    return <div className="ttm-native-field ttm-native-field-group" key={field.id} role="radiogroup" aria-label={field.label}>
                        <span className="ttm-native-field-label">{field.label}</span>
                        <div className={`ttm-native-choice-grid${field.variant === 'aspect' ? ' is-aspect' : ''}`}>
                            {field.options.map(option => {
                                const selected = option.value === current;
                                const frameBox = field.variant === 'aspect' ? aspectPreviewStyle(option.value) : null;
                                const { primary, secondary } = field.variant === 'aspect' ? splitOptionLabel(option.label) : { primary: option.label };
                                return <button type="button" role="radio" aria-checked={selected} key={option.value} disabled={busy}
                                    className={`ttm-native-choice-card${selected ? ' is-selected' : ''}`}
                                    onClick={() => update(field.id, option.value)}>
                                    {frameBox && <span className="ttm-native-aspect-box" aria-hidden="true"><i style={{ width: frameBox.width, height: frameBox.height }} /></span>}
                                    <span className="ttm-native-choice-text">
                                        <strong>{primary}</strong>
                                        {secondary && <small>{secondary}</small>}
                                    </span>
                                </button>;
                            })}
                        </div>
                        {field.hint && <small className="ttm-native-field-hint">{field.hint}</small>}
                    </div>;
                }
                return <label className={`ttm-native-field${field.type === 'checkbox' ? ' is-check' : ''}`} key={field.id}>
                    <span className="ttm-native-field-label">{field.label}</span>
                    {field.type === 'checkbox' ? <input type="checkbox" required={field.required} checked={values[field.id] === true} disabled={busy} onChange={event => update(field.id, event.currentTarget.checked)} />
                        : field.type === 'select' ? <select className="ttm-select-input" required={field.required} value={String(values[field.id])} disabled={busy} onChange={event => update(field.id, event.currentTarget.value)}>{field.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
                        : field.type === 'textarea' ? <textarea className="ttm-native-input" rows={4} maxLength={4000} required={field.required} placeholder={field.placeholder} value={String(values[field.id])} disabled={busy} onChange={event => update(field.id, event.currentTarget.value)} />
                        : <input className="ttm-native-input" maxLength={4000} required={field.required} placeholder={field.placeholder} value={String(values[field.id])} disabled={busy} onChange={event => update(field.id, event.currentTarget.value)} />}
                    {field.hint && <small className="ttm-native-field-hint">{field.hint}</small>}
                </label>;
            })}
            {uploadError && <p role="alert" className="ttm-native-error">{uploadError}</p>}
            {!!panel.actions?.length && <div className="ttm-native-actions">{panel.actions.map(action => {
                const cls = action.kind === 'primary' ? 'ttm-btn-primary'
                    : action.kind === 'danger' ? 'ttm-btn-secondary ttm-native-btn-danger'
                    : action.kind === 'ghost' ? 'ttm-btn-ghost'
                    : 'ttm-btn-secondary';
                if (action.upload === 'image') {
                    return <span key={action.id} style={{ display: 'inline-flex' }}>
                        <button type="button" disabled={busy} className={cls} onClick={event => (event.currentTarget.nextElementSibling as HTMLInputElement | null)?.click()}>
                            {action.icon && <PanelSvgIcon name={action.icon} size={15} />}
                            <span>{uploading ? '正在导入…' : action.label}</span>
                        </button>
                        <input type="file" hidden accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={event => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = '';
                            if (!file || busy) return;
                            setUploading(true); setUploadError('');
                            void (async () => {
                                const { mediaRpc, saveMedia, validateImageFile } = await import('./media');
                                const mime = await validateImageFile(file);
                                const media = await saveMedia(owner, file.name || '参考图', file.slice(0, file.size, mime));
                                const ok = await onAction({ id: action.id, values: { ...values, mediaId: media.id, fileName: (file.name || '本地图片').slice(0, 120) }, state: panel.state });
                                if (ok === false) await mediaRpc(owner, 'remove', media.id, new AbortController().signal).catch(() => {});
                            })().catch(error => setUploadError(errorMessage(error))).finally(() => setUploading(false));
                        }} />
                    </span>;
                }
                return <button type="submit" key={action.id} value={action.id} disabled={busy} className={cls}>
                    {action.icon && <PanelSvgIcon name={action.icon} size={15} />}
                    <span>{action.label}</span>
                </button>;
            })}</div>}
        </form>
    </div>;
}
