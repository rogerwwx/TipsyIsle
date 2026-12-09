import { lazy, Suspense, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CommandInput, MessageRef, Panel } from '../../../packages/plugin-sdk/index.js';
import { createReactiveStore } from '../../store/reactive-store';
import type { ChatMessageNode } from '../../types';
import { AnchoredDialog } from '../../shell/AnchoredDialog';
import { Icon } from '../../shell/Icon';
import { captureReadingBookmark, readReadingBookmark, readingSwipeId } from '../../shell/reading-bookmark';
import { nativePluginStore, errorMessage, canRun, type InstalledPlugin } from './catalog';
import { listNativeCommands, runNativeCommand, watchNativeCommand, type CommandSession, type PluginCommand } from './host';
import { liveStory, messageRef, sameMessageRef, watchStory, type StoryView } from './story-port';
import { PluginPanel, SurfaceTask } from './PluginSurface';
import { indexSlot } from './profile-extensions';
import './native-plugins.css';
import './lumina-studio.css';
import { studioSlot } from './studio-slot';
import { latentFilm } from './latent-film';
import { jobActivity } from './jobs';
import { hostMessageHidden } from '../../compatibility/chat-message-codec';
import { StoryFilmstrip } from './StoryFilmstrip';
const DirectorSettings=lazy(()=>import('./DirectorSettings').then(module=>({default:module.DirectorSettings})));
type StudioTab='本楼暗房'|'角色档案'|'胶片轨'|'导演设置';
type StudioRequest={pluginId:string;tab:StudioTab;target?:MessageRef;media?:CommandInput['media'];chat?:string;route?:string;anchor?:HTMLElement;nonce:number};
const studio=createReactiveStore<{request:StudioRequest|null}>(()=>({request:null}));
function openStudio(pluginId:string,tab:StudioTab,target?:MessageRef,anchor?:HTMLElement,media?:CommandInput['media']){const ref=liveStory().ref;studio.setState({request:{pluginId,tab,target,anchor,media,chat:ref?.chatId,route:ref?.routeId,nonce:++sequence}});}

interface Request { commands: PluginCommand[]; view: StoryView; target?: MessageRef; media?: CommandInput['media']; reading?: MessageRef; selected?: PluginCommand; nonce: number; anchor?: HTMLElement; initialAction?:CommandInput['action'] }
const picker = createReactiveStore<{ request: Request | null }>(() => ({ request: null }));
let sequence = 0;
const close = () => picker.setState({ request: null });
export function openMessagePluginPicker(id: string, swipe: string, updatedAt?: number) {
    const view = liveStory();
    const node = view.path.find(item => item.id === id);
    if (!node || messageRef(node).swipeId !== swipe || node.updatedAt !== updatedAt) throw new Error('这条回复已经改变，请重新打开消息菜单');
    const target = messageRef(node), commands = listNativeCommands('message', view, target);
    if (!commands.length) throw new Error('这条回复没有可用的插件操作');
    picker.setState({ request: { commands, view, target, nonce: ++sequence } });
}

export function openPluginMessageCommand(pluginId: string, commandId: string, node: ChatMessageNode, media?: CommandInput['media']) {
    const view = liveStory();
    const target = messageRef(node);
    const liveNode = view.path.find(item => item.id === node.id);
    if (!liveNode || !sameMessageRef(messageRef(liveNode), target)) throw new Error('这条回复已经改变，请重试');
    const commands = listNativeCommands('message', view, target, !!media);
    const matched = commands.find(item => item.plugin.manifest.id === pluginId && item.spec.id === commandId);
    if (!matched) throw new Error(`找不到插件命令：${commandId}`);
    if(studioSlot(matched.plugin.manifest)?.floor===commandId){openStudio(pluginId,'本楼暗房',target,undefined,media);return;}
    picker.setState({ request: { commands: [matched], selected: matched, view, target, media, nonce: ++sequence } });
}

export function PluginButtons({ message, onOpen }: { message?: ChatMessageNode; onOpen?(): void }) {
    nativePluginStore.useStore(state => state.catalog);
    nativePluginStore.useStore(state => state.maintenance);
    const view = liveStory();
    const target = message ? messageRef(message) : undefined;
    const commands = listNativeCommands(message ? 'message' : 'composer', view, target);
    return <>{commands.map(command => <button type="button" key={command.key} title={command.plugin.manifest.name}
        className={message ? 'ttm-btn-ghost' : 'ttm-btn-secondary'} onClick={event => {
            const spec=studioSlot(command.plugin.manifest);if(spec && [spec.export,spec.floor].includes(command.spec.id)){onOpen?.();openStudio(command.plugin.manifest.id,message?'本楼暗房':'胶片轨',target,event.currentTarget);return;}
            onOpen?.(); picker.setState({ request: { commands: [command], selected: command, view, target, nonce: ++sequence, anchor: event.currentTarget } });
        }}>{command.spec.label}</button>)}</>;
}

export function WorkspacePluginMenu({storyPage=true}:{storyPage?:boolean}) {
    const catalog=nativePluginStore.useStore(state => state.catalog);
    nativePluginStore.useStore(state => state.maintenance);
    const view = liveStory(), commands = listNativeCommands('workspace', view);
    const pending=latentFilm.useStore(state=>state.items);
    const jobs=jobActivity.useStore(state=>state.items);
    return <>{storyPage && view.ref && catalog.plugins.map(plugin=>{const spec=studioSlot(plugin.manifest),id=plugin.manifest.id;if(!canRun(plugin)||!plugin.grants.includes('ui.panel'))return null;
        const rec=pending.some(item=>item.owner===id && item.digest===plugin.digest && item.item.status==='developing' && view.path.some(node=>node.id===item.message && readingSwipeId(node)===item.swipe)) || jobs.some(job=>job.owner===`${id}:${plugin.digest}` && job.chat===view.ref?.chatId && (!job.message || view.path.some(node=>node.id===job.message && readingSwipeId(node)===job.swipe)));
        const tabs={floor:'本楼暗房',archive:'角色档案',filmstrip:'胶片轨',settings:'导演设置'} as const;
        return (plugin.manifest.headerActions ?? (spec?[{icon:'aperture' as const,title:spec.title,tab:'floor' as const}]:[])).map((action,index)=>{
            const selected=commands.find(command=>command.plugin.manifest.id===id && command.spec.id===action.command);
            if(action.tab?!spec:!selected)return null;
            return <button key={`${id}:${index}`} type="button" className="ttm-icon-btn ls-trigger" title={action.title} aria-label={action.ariaLabel??action.title} aria-haspopup="dialog" onClick={event=>action.tab?openStudio(id,tabs[action.tab],undefined,event.currentTarget):picker.setState({request:{commands:[selected!],selected,view,nonce:++sequence,anchor:event.currentTarget}})}><Icon name={action.icon}/>{action.tab==='floor' && rec && <span className="ls-rec">REC ●</span>}</button>;});})}{!!commands.length && <button type="button" className="ttm-icon-btn ttm-native-workspace-trigger" title="插件工具" aria-label="插件工具" aria-haspopup="dialog"
        onClick={event => {
            const stream = document.querySelector<HTMLElement>('.ttm-chat-stream');
            const rows = stream?.querySelectorAll<HTMLElement>(':scope > [data-message-id]');
            const visible = stream && stream.clientHeight && rows?.length
                ? captureReadingBookmark(stream.getBoundingClientRect().top, rows.length, index => rows[index])
                : undefined;
            const bookmark = visible ?? (view.ref && readReadingBookmark(view.ref.chatId));
            const reading = view.path.find(node => node.id === bookmark?.messageId && readingSwipeId(node) === bookmark.swipeId);
            picker.setState({ request: { commands, view, reading: reading && messageRef(reading), nonce: ++sequence, anchor: event.currentTarget } });
        }}><Icon name="plugin" /></button>}</>;
}

function CommandDialog({ request,embedded=false,revision }: { request: Request;embedded?:boolean;revision?:number }) {
    const [selected, select] = useState(request.selected);
    const [reply, setReply] = useState<{ panel: Panel; step: number } | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const [invalid, setInvalid] = useState(false);
    const [completion, setCompletion] = useState<{ id: string; state: string }>();
    const delivered = useRef(new Set<string>());
    const renderedRevision=useRef(revision);
    const running = useRef<AbortController>();
    const cancel = () => { const controller = running.current; running.current = undefined; controller?.abort(); };
    const session = (command: PluginCommand): CommandSession => ({ command, view: request.view, target: request.target, media: request.media, reading: request.reading });
    useEffect(() => {
        const subscriptions = (selected ? [selected] : request.commands).map(command => watchNativeCommand(session(command), () => {
            cancel(); setPending(false); setInvalid(true);
        }));
        return () => subscriptions.forEach(unsubscribe => unsubscribe());
    }, [selected, request]);
    const run = async (command: PluginCommand, action?: CommandInput['action'], indexRefresh=false): Promise<boolean> => {
        if (running.current || invalid) return false;
        const controller = new AbortController();
        running.current = controller;
        setPending(true); setError('');
        try {
            const panel = await runNativeCommand(session(command), controller.signal, action, indexRefresh);
            if (controller.signal.aborted) return false;
            if (panel) setReply(previous => ({ panel, step: (previous?.step ?? 0) + 1 })); else if(!embedded)close();else setReply(null);
            return true;
        } catch (error) { if (!controller.signal.aborted) setError(errorMessage(error)); return false; }
        finally { if (running.current === controller) { running.current = undefined; setPending(false); } }
    };
    useEffect(() => { if (selected) void run(selected,request.initialAction); return cancel; }, [selected]);
    const task = reply?.panel.task;
    useEffect(()=>{
        if(renderedRevision.current===revision || pending || invalid || error || !selected || !reply?.panel.blocks?.some(block=>block.type==='shot-list'))return;
        renderedRevision.current=revision;void run(selected);
    },[revision,reply,pending,invalid,error,selected]);
    useEffect(()=>{
        const state=reply?.panel.state;
        if(pending || error || invalid || !selected || selected.spec.location!=='workspace' || !indexSlot(selected.plugin)?.commands.includes(selected.spec.id) || !state || typeof state!=='object' || Array.isArray(state) || state.pending!==true)return;
        const timer=setTimeout(()=>void run(selected,{id:'refresh',values:{},state},true),850);
        return ()=>clearTimeout(timer);
    },[reply,selected,pending,invalid,error]);
    useEffect(() => {
        if (!pending && !invalid && selected && task?.onFinished && completion?.id === task.id && !delivered.current.has(task.id)) {
            delivered.current.add(task.id);
            void run(selected, { id: task.onFinished, values: { taskId: task.id, taskState: completion.state }, state: reply?.panel.state });
        }
    }, [pending, invalid, selected, task, completion]);
    const title = reply?.panel.title ?? selected?.spec.label ?? (request.target ? '本楼插件' : '插件工具');
    const surface = selected?.spec.surface ?? 'dialog';
    const panelTheme = reply?.panel.theme ?? 'default';
    const owner = selected && `${selected.plugin.manifest.id}:${selected.plugin.fingerprint}`;
    const content=<>
        {invalid ? <p role="status" className="ttm-settings-note">剧情或插件状态已改变。请关闭面板，在当前路线重新打开。</p> : <>
            {!embedded && selected && !reply?.panel.eyebrow && <p className="ttm-native-panel-byline">{selected.plugin.manifest.name}</p>}
            {!selected && <div className="ttm-native-command-list">{request.commands.map(command => <button type="button" key={command.key} className="ttm-btn-secondary" onClick={() => select(command)}>{command.spec.label}<small>{command.plugin.manifest.name}</small></button>)}</div>}
            {pending && <p role="status" className="ttm-settings-note ttm-native-pending">正在显影与处理…</p>}
            {error && <p role="alert" className="ttm-native-error">{error}</p>}
            {task && owner && <SurfaceTask key={task.id} owner={owner} id={task.id} onFinished={state => setCompletion({ id: task.id, state })} />}
            {reply && selected && owner && <PluginPanel key={reply.step} owner={owner} permissions={selected.plugin.grants} panel={reply.panel} disabled={pending} onAction={action => run(selected, action)} />}
            {error && !reply && selected && <button type="button" className="ttm-btn-secondary" disabled={pending} onClick={() => void run(selected)}>重试</button>}
        </>}
    </>;
    return embedded?<div className="ls-command">{content}</div>:<AnchoredDialog anchor={request.anchor ?? document.body} title={title} compact={surface === 'dialog'} centered fitContent surface={surface} className={`ttm-native-command-dialog${selected && studioSlot(selected.plugin.manifest)?' ls-silver':panelTheme !== 'default' ? ` is-theme-${panelTheme}` : ''}`} onClose={close}>{content}</AnchoredDialog>;
}

function Studio({request,plugin}:{request:StudioRequest;plugin:InstalledPlugin}){
    const path=useSyncExternalStore(watchStory,()=>liveStory().path),view=liveStory();
    const spec=studioSlot(plugin.manifest)!;
    const [tab,setTab]=useState(request.tab),[archive,setArchive]=useState(spec.archive),[rebuild,setRebuild]=useState(0);
    const [media,setMedia]=useState(request.media);
    const [target,setTarget]=useState(()=>{if(request.target)return request.target;
        const stream=document.querySelector<HTMLElement>('.ttm-chat-stream'),rows=stream?.querySelectorAll<HTMLElement>(':scope > [data-message-id]');
        const bookmark=stream?.clientHeight && rows?.length?captureReadingBookmark(stream.getBoundingClientRect().top,rows.length,index=>rows[index]):view.ref && readReadingBookmark(view.ref.chatId);
        const position=bookmark?path.findIndex(node=>node.id===bookmark.messageId && readingSwipeId(node)===bookmark.swipeId):-1;
        const node=path.slice(0,position<0?path.length:position+1).reverse().find(node=>node.role==='assistant' && !hostMessageHidden(node,view.chatMetadata));return node && messageRef(node);});
    const floor=target && path.find(node=>node.id===target.messageId && sameMessageRef(messageRef(node),target));
    const dismiss=()=>studio.setState({request:null});
    useEffect(()=>{if(view.ref?.chatId!==request.chat || view.ref?.routeId!==request.route)dismiss();},[view.ref,request]);
    const commandId=tab==='本楼暗房'?spec.floor:tab==='角色档案'?archive:'';
    const exportFilm=async(signal:AbortSignal)=>{
        const command=listNativeCommands('composer',view).find(item=>item.plugin.manifest.id===plugin.manifest.id && item.spec.id===spec.export);
        if(!command)throw Error('当前无法导出纪事，请确认剧情已生成完毕且插件已启用。');
        await runNativeCommand({command,view},signal,{id:'export',values:{}});
    };
    const commandRequest=useMemo(()=>{
        const location=commandId===spec.floor?'message':'workspace',at=location==='message' && floor?messageRef(floor):undefined;
        if(location==='message' && !at)return;
        const selected=listNativeCommands(location,view,at).find(command=>command.plugin.manifest.id===plugin.manifest.id && command.spec.id===commandId);
        if(selected)return {commands:[selected],selected,view,target:at,media:location==='message' && sameMessageRef(target,request.target)?media:undefined,reading:location==='workspace' && floor?messageRef(floor):undefined,nonce:0,initialAction:commandId===spec.archive && rebuild?{id:'rebuild',values:{}}:undefined};
    },[commandId,floor,plugin,view.ref,view.busy,rebuild,media,target,request.target]);
    const bucket=floor && target && floor.nativePluginReplies?.[target.swipeId]?.[plugin.manifest.id];
    const command=commandRequest?<CommandDialog key={`${commandId}:${floor?.id}:${target?.revision}:${commandRequest.media?.slotId}:${rebuild}:${plugin.digest}`} request={commandRequest} revision={commandId===spec.floor?bucket?.version:undefined} embedded/>:<p role="status">{view.busy?'剧情正在生成，结束后即可操作。':'此楼没有可用操作，或插件未提供此命令。'}</p>;
    return <AnchoredDialog surface="sheet" className="ls-studio ls-silver" anchor={request.anchor??document.body} title={spec.title} onClose={dismiss}><div className="ls-brand">{spec.imprint} <span>35MM / SILVER GELATIN</span></div>
        <nav className="ls-tabs" aria-label="工作台页面" data-tab={tab}>{(['本楼暗房','角色档案','胶片轨','导演设置'] as const).map(name=><button key={name} aria-current={tab===name?'page':undefined} onClick={()=>{setTab(name);setRebuild(0);}}>{name}</button>)}</nav>
        <div key={tab} className="ls-tab-page">
        {tab==='本楼暗房' && commandRequest?.media && <button type="button" onClick={()=>setMedia(undefined)}>查看本楼全部镜头</button>}
        {tab==='本楼暗房' && <><label className="ls-floor-picker"><code>FLOOR</code><select aria-label="选择暗房楼层" value={floor?.id??''} onChange={event=>{const node=path.find(item=>item.id===event.target.value);if(node)setTarget(messageRef(node));}}>{!floor && <option value="">选择楼层</option>}{path.filter(node=>node.role==='assistant' && !hostMessageHidden(node,view.chatMetadata)).map(node=><option key={node.id} value={node.id}>第 {node.floor} 楼 · {node.speakerName}</option>)}</select></label>{command}</>}
        {tab==='角色档案' && <><nav className="ls-subnav">{[spec.archive,spec.combos,...(spec.wardrobe?[spec.wardrobe]:[])].map(id=><button key={id} aria-pressed={archive===id} onClick={()=>{setArchive(id);setRebuild(0);}}>{plugin.manifest.commands?.find(command=>command.id===id)?.label??id}</button>)}</nav>{command}</>}
        {tab==='胶片轨' && <StoryFilmstrip view={view} plugin={plugin} onExport={exportFilm} jump={node=>{dismiss();window.dispatchEvent(new CustomEvent('tipsy-reading-floor',{detail:{chat:view.ref?.chatId,target:messageRef(node)}}));}}/>}
        {tab==='导演设置' && <Suspense fallback={<p>正在读取设置…</p>}><DirectorSettings plugin={plugin} rebuild={()=>{setRebuild(count=>count+1);setArchive(spec.archive);setTab('角色档案');}}/></Suspense>}
        </div></AnchoredDialog>;
}

export function NativePluginCommandHost() {
    const request = picker.useStore(state => state.request);
    const workbench=studio.useStore(state=>state.request),plugin=nativePluginStore.useStore(state=>state.catalog.plugins.find(item=>item.manifest.id===workbench?.pluginId));
    return <>{workbench && plugin && canRun(plugin) && plugin.grants.includes('ui.panel') && <Studio key={workbench.nonce} request={workbench} plugin={plugin}/>}{request && <CommandDialog key={request.nonce} request={request}/>}</>;
}
