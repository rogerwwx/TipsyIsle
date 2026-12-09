import { initializeLanSync } from '../core/sync/engine';
import { hydrateStorySettings } from '../registry/schema-registry';
import { initializeNativeRuntime } from '../core/native-runtime';
import { androidGenerationAvailable } from '../core/android-generation';
import { refreshExtensionCatalog } from '../compatibility/extension-host';
import { hydrateWorkspaceFromPlatform, authorMessageRevision, setStatusBanner } from '../store/workspace-store';
import { hydrateVariablesFromPlatform } from '../store/scoped-variable-store';
import { hydrateThemeFromPlatform } from '../theme/theme-engine';
import { hydrateAppearance } from '../theme/appearance-store';
import { initializeNativePlugins } from '../plugins/native/catalog';
import { loadConnections } from '../plugins/native/connections';
import { observeNativeRoutes } from '../plugins/native/host';
import { initializeStoryChanges } from '../plugins/native/events';
import { registeredSnapshots, suspendRegisteredPersistence } from '../store/persistence';
import { installWorkspaceCompatibility } from '../compatibility/workspace-host';
import { diagnosticErrorKind, diagnosticOperation } from '../core/diagnostics';

installWorkspaceCompatibility();
let bootstrap: Promise<void> | undefined;
export function initializeWorkspace(): Promise<void> {
    if (bootstrap) return bootstrap;
    const report = diagnosticOperation('启动', '载入应用');
    let stage = '连接原生运行环境';
    return bootstrap = (async () => {
        const times: string[] = [];
        let since = performance.now();
        const measured = (label: string) => { const now = performance.now(); times.push(`${label} ${Math.round(now - since)} ms`); since = now; };
        await initializeNativeRuntime();
        measured('原生连接');
        stage = '读取主题和设置';
        await hydrateThemeFromPlatform();
        await hydrateAppearance();
        await hydrateStorySettings();
        await loadConnections().catch(() => {});
        measured('主题及设置');
        const finish = suspendRegisteredPersistence();
        try {
            stage = '恢复会话与变量';
            await hydrateVariablesFromPlatform();
            measured('变量读取');
            await hydrateWorkspaceFromPlatform(false);
            measured('恢复工作区');
            stage = '载入扩展目录';
            await refreshExtensionCatalog();
            await initializeStoryChanges(authorMessageRevision, registeredSnapshots()).catch(error => console.warn('无法载入插件存档日志', error));
            await finish(true);
            if (androidGenerationAvailable()) await (await import('../store/workspace/android-draft')).recoverAndroidDraft().catch(() => setStatusBanner('后台草稿暂时无法恢复，原有存档未清空。'));
            measured('扩展与保存确认');
            report('成功', { stage: '工作区就绪', detail: times.join('；') });
            observeNativeRoutes();
            void initializeNativePlugins().catch(() => {});
            if (androidGenerationAvailable()) void import('../plugins/native/background-media').then(module=>module.observeBackgroundMedia()).catch(()=>{});
            // Sync initialization itself waits for the author runtime and a quiet moment.
            setTimeout(() => {
                void initializeLanSync().catch(error => setStatusBanner(`互通初始化失败：${String(error)}`));
            }, 0);
        } catch (error) { await finish(false); throw error; }
    })().catch(error => { report('失败', { stage, code: diagnosticErrorKind(error) }); bootstrap = undefined; throw error; });
}
