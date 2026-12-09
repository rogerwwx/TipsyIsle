import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { MediaAction } from '../../packages/plugin-sdk/index.js';
import { compatibilityOrigin } from '../core/native-runtime';
import { recordDiagnostic } from '../core/diagnostics';
import { saveExport } from '../core/platform-files';
import { nativePluginStore, type InstalledPlugin } from '../plugins/native/catalog';
import { latentFilm } from '../plugins/native/latent-film';
import { loadMedia, mediaIdentity } from '../plugins/native/media';
import { openPluginMessageCommand } from '../plugins/native/PluginCommands';
import { canDeleteFilm, currentMediaTake, dispatchMediaAction, projectMedia, type MediaProjection } from '../plugins/native/reply-media';
import { FilmLightbox, StageLight } from '../plugins/native/ReplyMediaSlot';
import { FilmActionSheet } from '../plugins/native/FilmActionSheet';
import { studioSlot } from '../plugins/native/studio-slot';
import { readingSwipeId } from '../shell/reading-bookmark';
import { getActiveChatMessages, workspaceStore } from '../store/workspace-store';
import type { CompatFilmSlot } from './film-surface';

export function CompatibilityFilms({
    frame,
    session,
    showStage = true,
}: {
    frame: RefObject<HTMLIFrameElement>;
    session: string;
    showStage?: boolean;
}) {
    const nodes = workspaceStore.useStore(getActiveChatMessages);
    const catalog = nativePluginStore.useStore((state) => state.catalog);
    const latent = latentFilm.useStore((state) => state.items);
    const slots = useMemo(
        () => new Map(nodes.flatMap(projectMedia).map((slot) => [slot.key, slot])),
        [nodes, catalog, latent],
    );
    const filmToken = useMemo(() => crypto.randomUUID(), [session]);
    const inFlightMediaIdsRef = useRef(new Set<string>());
    const activeSessionRef = useRef(session);
    const slotsRef = useRef(slots);
    slotsRef.current = slots;

    const [visible, setVisible] = useState('');
    const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({});
    const [faults, setFaults] = useState<Record<string, string>>({});
    const [lightboxKey, setLightboxKey] = useState('');
    const [toolsKey,setToolsKey]=useState(''),tools=slots.get(toolsKey);

    useEffect(() => {
        activeSessionRef.current = session;
        inFlightMediaIdsRef.current.clear();
        setBusyKeys({});
        setFaults({});
        setLightboxKey('');
        setToolsKey('');
        return () => {
            if (activeSessionRef.current === session) {
                activeSessionRef.current = '';
            }
        };
    }, [frame, session]);

    const deliverMedia = useCallback(
        (mediaId: string, plugin: InstalledPlugin) => {
            if (!mediaId) return;
            if (inFlightMediaIdsRef.current.has(mediaId)) return;
            inFlightMediaIdsRef.current.add(mediaId);
            const owner = mediaIdentity(plugin);
            void loadMedia(owner, mediaId)
                .then(async ({ blob, handle }) => {
                    const mime = /^image\/(?:png|jpeg|webp)$/.test(blob.type) ? blob.type : handle.mime;
                    if (!/^image\/(?:png|jpeg|webp)$/.test(mime)) return;
                    const bytes = await blob.arrayBuffer();
                    if (activeSessionRef.current !== session) return;
                    frame.current?.contentWindow?.postMessage(
                        {
                            kind: 'compat:film-media',
                            session,
                            mediaId,
                            bytes,
                            mime,
                            name: handle.name,
                        },
                        compatibilityOrigin,
                        [bytes],
                    );
                })
                .catch(() => {})
                .finally(() => {
                    inFlightMediaIdsRef.current.delete(mediaId);
                });
        },
        [frame, session],
    );

    useEffect(() => {
        const win = frame.current?.contentWindow;
        if (!win) return;

        const payload: CompatFilmSlot[] = [...slots.values()].map(({ key, node, plugin, item, sceneGroup, waiting }) => {
            const takes = item.takes ?? [];
            const takeIndex = takes.length ? Math.min(item.activeTake ?? 0, takes.length - 1) : 0;
            const mediaId = takes[takeIndex]?.id;
            return {
                key,
                sceneGroup, list:plugin.settings.scene_stack_layout==='list', waiting,
                message: node.id,
                swipe: readingSwipeId(node),
                anchor: item.anchor,
                status: item.status,
                label: item.label,
                subtitle: item.subtitle,
                ratio: item.aspectRatio ?? '3:2',
                palette: studioSlot(plugin.manifest)?['#13151A','#0B0C0F']:item.palette,
                presentation: item.presentation,
                takeIndex,
                takeCount: takes.length,
                canStage: plugin.grants.includes('ui.stage'),
                studioSheet:!!studioSlot(plugin.manifest),
                canDelete: canDeleteFilm(plugin, item),
                mediaId,
                commandId: item.commandId,
                actions: item.actions,
                busy: !!busyKeys[key],
                fault: faults[key],
            };
        });
        win.postMessage({ kind: 'compat:film-slots', session, filmToken, slots: payload }, compatibilityOrigin);

    }, [frame, slots, session, filmToken, busyKeys, faults]);

    useEffect(() => {
        const receive = (event: MessageEvent) => {
            if (
                event.origin !== compatibilityOrigin ||
                event.source !== frame.current?.contentWindow ||
                event.data?.session !== session
            ) {
                return;
            }
            if (event.data?.kind === 'compat:film-visible') {
                setVisible(typeof event.data.visible === 'string' ? event.data.visible : '');
                return;
            }
            if (event.data?.kind === 'compat:film-media-need' && Array.isArray(event.data.mediaIds)) {
                for (const rawId of event.data.mediaIds) {
                    if (typeof rawId !== 'string' || !rawId) continue;
                    for (const slot of slotsRef.current.values()) {
                        const takes = slot.item.takes ?? [];
                        const idx = takes.length ? Math.min(slot.item.activeTake ?? 0, takes.length - 1) : 0;
                        if (takes[idx]?.id === rawId || takes.some((t) => t.id === rawId)) {
                            deliverMedia(rawId, slot.plugin);
                            break;
                        }
                    }
                }
                return;
            }
            if (event.data?.kind !== 'compat:film-action' || event.data?.token !== filmToken) {
                return;
            }
            const key = typeof event.data.key === 'string' ? event.data.key : '';
            const action = typeof event.data.action === 'string' ? event.data.action : '';
            const slot: MediaProjection | undefined = slotsRef.current.get(key);
            if (!slot) return;

            if(action==='tools'){if(!slot.waiting && studioSlot(slot.plugin.manifest))setToolsKey(slot.key);return;}

            if (action === 'lightbox') {
                setLightboxKey(slot.key);
                return;
            }

            if (action === 'command') {
                const commandId = typeof event.data.commandId === 'string' ? event.data.commandId : '';
                if (!commandId) return;
                try {
                    const fromMedia = slot.plugin.manifest.commands?.some(command => command.id === commandId && command.replyMediaLabel);
                    const take = currentMediaTake(slot.item);
                    if (fromMedia && (!take || take.id !== event.data.mediaId || !slot.item.actions?.some(item => item.commandId === commandId))) {
                        throw new Error('当前插图已改变，请重新打开菜单');
                    }
                    openPluginMessageCommand(slot.plugin.manifest.id, commandId, slot.node, (fromMedia || commandId==='darkroom') && take ? { slotId: slot.item.slotId, id: take.id } : undefined);
                } catch (error) {
                    const msg = error instanceof Error ? error.message : String(error);
                    setFaults((prev) => ({ ...prev, [key]: msg }));
                }
                return;
            }

            if (action === 'save') {
                const takes = slot.item.takes ?? [];
                const idx = takes.length ? Math.min(slot.item.activeTake ?? 0, takes.length - 1) : 0;
                const mediaId = (typeof event.data.mediaId === 'string' && event.data.mediaId) || takes[idx]?.id;
                if (!mediaId) return;
                setBusyKeys((prev) => ({ ...prev, [key]: true }));
                const runSave = async () => {
                    const loaded = await loadMedia(mediaIdentity(slot.plugin), mediaId).then(({ blob, handle }) => ({ blob, name: handle.name }));
                    if (!loaded) return;
                    const base = (loaded.name || slot.item.label || 'lumina-frame').replace(/[\\/:*?"<>|]/g, '-');
                    const ext = loaded.blob.type.split('/')[1] || 'webp';
                    await saveExport(loaded.blob, /\.\w{1,6}$/.test(base) ? base : `${base}.${ext}`);
                };
                void runSave()
                    .catch((error) => {
                        setFaults((prev) => ({ ...prev, [key]: error instanceof Error ? error.message : String(error) }));
                    })
                    .finally(() => {
                        setBusyKeys((prev) => {
                            const next = { ...prev };
                            delete next[key];
                            return next;
                        });
                    });
                return;
            }

            if (['previous', 'next', 'reroll', 'bookmark', 'stage', 'custom', 'delete'].includes(action)) {
                const customId = typeof event.data.customId === 'string' ? event.data.customId : undefined;
                setBusyKeys((prev) => ({ ...prev, [key]: true }));
                setFaults((prev) => {
                    if (!(key in prev)) return prev;
                    const next = { ...prev };
                    delete next[key];
                    return next;
                });
                void dispatchMediaAction(slot, action as MediaAction['action'], customId)
                    .catch((error) => {
                        setFaults((prev) => ({ ...prev, [key]: error instanceof Error ? error.message : String(error) }));
                    })
                    .finally(() => {
                        setBusyKeys((prev) => {
                            const next = { ...prev };
                            delete next[key];
                            return next;
                        });
                    });
            }
        };
        window.addEventListener('message', receive);
        return () => window.removeEventListener('message', receive);
    }, [frame, session, filmToken, deliverMedia]);

    useEffect(
        () => () => frame.current?.contentWindow?.postMessage({ kind: 'compat:film-slots', session, filmToken, slots: [] }, compatibilityOrigin),
        [frame, session, filmToken],
    );

    const stage = useMemo(() => {
        const index = nodes.findIndex(node => node.id === visible);
        const cues = new Map<string, MediaProjection>();
        for (const slot of slots.values()) if (slot.cue && !cues.has(slot.node.id)) cues.set(slot.node.id, slot);
        for (let floor = index < 0 ? nodes.length - 1 : index; floor >= 0 && cues.size; floor--) {
            const cue = cues.get(nodes[floor].id); if (cue) return cue;
        }
    }, [nodes, slots, visible]);

    useEffect(() => {
        let mark = performance.now(), lastReport = -Infinity;
        const reset = () => { mark = performance.now(); };
        const timer = window.setInterval(() => {
            const now = performance.now(), delay = now - mark - 1000;
            if (!document.hidden && delay >= 1500 && now - lastReport >= 30000) {
                lastReport = now;
                recordDiagnostic('兼容', '阅读界面响应延迟', '进行中', {elapsedMs: Math.round(delay), detail: `插图槽位 ${slotsRef.current.size}；正在读取原图 ${inFlightMediaIdsRef.current.size}`});
            }
            mark = now;
        }, 1000);
        document.addEventListener('visibilitychange', reset);
        return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', reset); };
    }, []);
    const tint = showStage && stage?.cue?.overrideThemeWallpaper === true ? stage.cue.ambientTint : undefined;

    useEffect(() => {
        const publish = (color?: string) =>
            frame.current?.contentWindow?.postMessage({ kind: 'compat:presentation', session, stageTint: color ?? null }, compatibilityOrigin);
        publish(tint);
        return () => publish();
    }, [frame, session, tint]);

    const lightboxSlot = lightboxKey ? slots.get(lightboxKey) : undefined;

    return (
        <div className="ti-compat-films">
            {showStage && <StageLight slot={stage} />}
            {tools && <FilmActionSheet slot={tools} onZoom={()=>setLightboxKey(tools.key)} onClose={()=>setToolsKey('')}/>}
            {lightboxSlot && <FilmLightbox key={lightboxKey} slot={lightboxSlot} group={lightboxSlot.sceneGroup ? [...slots.values()].filter(slot=>slot.sceneGroup===lightboxSlot.sceneGroup) : undefined} onClose={() => setLightboxKey('')} />}
        </div>
    );
}
