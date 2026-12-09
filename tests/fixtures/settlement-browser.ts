import { installWorkspaceCompatibility } from '../../src/compatibility/workspace-host';
import { getActiveLorebooks } from '../../src/store/workspace/library';
import { compatibilityStoryReady, connectCompatibilityFrame, commandCompatibilityRuntime } from '../../src/compatibility/runtime-client';
import { normalizeCharacterCard } from '../../src/pipeline/normalizer';
import { workspaceStore } from '../../src/store/workspace/state';
import { getActiveChatMessages } from '../../src/store/workspace/queries';
import { sealBranchPoint, retryStoryFrom, selectChatBranch } from '../../src/store/workspace/branches';
import { readScopedVariables, scopedVariableStore } from '../../src/store/scoped-variable-store';
import { schemaRegistryStore } from '../../src/registry/schema-registry';
import { sendUserMessageAndGenerate, stopActiveGeneration } from '../../src/store/workspace/generation';
import { diagnosticsStore } from '../../src/core/diagnostics';

const script = `eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, async variables => {
    const last = getChatMessages(-1)[0];
    if (last?.role !== 'assistant') {
        if (last?.message === 'stop before model') {
            await getWorldbook('chapters');
            await new Promise(resolve => setTimeout(resolve, 1000));
            await updateWorldbookWith('chapters', entries => entries.map(entry => ({...entry, enabled:false})));
        }
        return;
    }
    await new Promise(resolve => setTimeout(resolve, 16500));
    await getWorldbook('chapters');
    await new Promise(resolve => setTimeout(resolve, 16500));
    for (let index = 0; index < 86; index++) {
        await updateWorldbookWith('chapters', entries => entries.map(entry => entry.uid === index ? {...entry, enabled:index >= 4} : entry));
    }
    variables.stat_data.count++;
});`;
const phoneScript = `
function loadFontAwesome() {
    if ($('link[href*="font-awesome"]').length) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/fixture-font-awesome.css';
    document.head.appendChild(link);
}
function initializeMobilePhone() {
    loadFontAwesome();
    $('head').append('<style id="mobile-phone-styles">#fixture-phone { position: fixed; top: 0; right: 0; }</style>');
    $('body').append('<button id="fixture-phone"><i class="fas fa-info"></i></button>');
    $(document).on('click', '#fixture-phone', function () { this.dataset.open = 'true'; });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') delete document.getElementById('fixture-phone').dataset.open;
    });
}
$(initializeMobilePhone);`;
const card = normalizeCharacterCard({ name: 'Settlement fixture', first_mes: 'Opening', character_book: { name: 'chapters', entries: Array.from({ length: 153 }, (_, index) => ({ id: index, comment: `chapter ${index}`, content: `chapter ${index}`, enabled: true, keys: [] })) }, extensions: { tavern_helper: { scripts: [
    { type: 'script', id: 'test-chapter', name: 'test chapter', enabled: true, content: script },
    { type: 'script', id: 'test-phone', name: 'test phone', enabled: true, content: phoneScript },
] } } });
const messages = Array.from({ length: 101 }, (_, floor) => ({ id: `floor-${floor}`, messageId: `floor-${floor}`, chatId: 'fixture', floor, parentId: floor ? `floor-${floor - 1}` : null, activeSwipeIndex: 0, role: floor % 2 ? 'user' as const : 'assistant' as const, speakerName: floor % 2 ? 'user' : card.name, content: `floor ${floor}`, swipes: [`floor ${floor}`], reasoning: '', createdAt: floor, updatedAt: floor }));
workspaceStore.setState({ activeChatId: 'fixture', activeCharacterId: card.id, characters: [card], storyCharacter: card, storyWorldbooks: [card.embeddedLorebook!], messages, activeLeafId: 'floor-100' });
scopedVariableStore.setState({ message: Object.fromEntries(messages.map(node => [node.id, { stat_data: { count: node.floor }, initialized_lorebooks: { chapters: [] } }])), extension: { EjsTemplate: { enabled: false } } });
schemaRegistryStore.setState(draft => { draft.values['api.custom_url'] = 'http://127.0.0.1:5193/model'; draft.values['api.stream'] = false; });
sealBranchPoint(true);
let frame: HTMLIFrameElement;
function mount() {
    frame?.remove();
    frame = document.createElement('iframe');
    frame.src = 'http://127.0.0.1:5181/compat.html';
    frame.onload = () => connectCompatibilityFrame(frame.contentWindow!, 'fixture');
    document.body.append(frame);
}
installWorkspaceCompatibility();
window.addEventListener('tipsy-compatibility-reload', mount);
window.addEventListener('tipsy-compatibility-fault', () => frame.remove());
mount();
Object.assign(window, { fixture: {
    ready: () => compatibilityStoryReady('fixture'), fork: () => retryStoryFrom('floor-100'), original: () => selectChatBranch('floor-100'),
    send: (text = 'continue') => sendUserMessageAndGenerate(text), stop: stopActiveGeneration, mount,
    settle: (signal: AbortSignal) => commandCompatibilityRuntime('settle', ['mock reply', {stat_data:{count:100}}], true, false, signal),
    state: () => { const path = getActiveChatMessages(), node = path.at(-1)!;
        return { id: node.id, count: (readScopedVariables('message', { messageId: node.id }).stat_data as any)?.count, oldCount: (readScopedVariables('message', { messageId: 'floor-100' }).stat_data as any)?.count,
            complete: !node.extra?.tipsy_generation_incomplete, error: node.extra?.tipsy_generation_terminal, disabled: !!getActiveLorebooks()[0].entries[0].disabled,
            bookTimings: diagnosticsStore.getState().entries.filter(entry => entry.action === '世界书请求分解').map(entry => entry.detail),
            startupTimings: diagnosticsStore.getState().entries.filter(entry => entry.action === '初始化作者运行环境' && entry.result === '成功').map(entry => entry.detail),
            writeTimings: diagnosticsStore.getState().entries.filter(entry => entry.action === '世界书宿主分段').map(entry => entry.detail),
            timings: diagnosticsStore.getState().entries.filter(entry => entry.action === 'MVU 结算分解').map(entry => [entry.stage, entry.elapsedMs, entry.detail]) }; },
} });
