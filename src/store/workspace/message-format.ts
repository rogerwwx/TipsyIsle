import { applyRegexScripts, evaluateMacros, orderedRegexScripts } from '../../pipeline/macro-regex-engine';
import { resolveMergedVariables, getScopedVariables } from '../scoped-variable-store';
import type { ChatMessageNode } from '../../types';
import { globalRegexes } from '../global-regex-store';
import { workspaceStore } from './state';
import { getActivePreset, getActiveCharacter } from './library';
import { getActiveChatMessages } from './queries';

export function formatMessageWithoutTemplate(node: ChatMessageNode, onRenderMacro?: () => void): string {
    const state = workspaceStore.getState();
    const card = getActiveCharacter(state);
    const preset = getActivePreset(state);
    const variableContext = { presetId: preset.id, characterId: card.id, chatId: state.activeChatId, messageId: node.id, floor: node.floor };
    const scopes = () => {
        const scopedMessage = getScopedVariables('message', variableContext);
        const swipeMessage = (node.extra?.swipeVariables as Record<number, Record<string, unknown>> | undefined)?.[node.activeSwipeIndex];
        return { global: getScopedVariables('global'), chat: getScopedVariables('chat', variableContext), message: Object.keys(scopedMessage).length ? scopedMessage : swipeMessage ?? {},
            character: getScopedVariables('character', variableContext), preset: getScopedVariables('preset', variableContext) };
    };
    let merged: ReturnType<typeof resolveMergedVariables> | undefined, globals: ReturnType<typeof getScopedVariables> | undefined, scoped: ReturnType<typeof scopes> | undefined;
    const macroContext = {
        onRenderMacro,
        userName: state.userName,
        charName: card.name,
        get variables() { return merged ??= resolveMergedVariables(variableContext); },
        get globalVariables() { return globals ??= getScopedVariables('global'); },
        get variableScopes() { return scoped ??= scopes(); },
        variableContext,
    };
    const macroExpanded = node.content.split(/(<%[\s\S]*?%>)/g).map(part => part.startsWith('<%') ? part : evaluateMacros(part, macroContext)).join('');
    const depth = Math.max(0, getActiveChatMessages(state).length - 1 - node.floor);
    return applyRegexScripts(macroExpanded, orderedRegexScripts(globalRegexes(), preset.regexScripts, card.regexScripts), {
        stage: 'render', role: node.role, depth, macroContext,
    });
}
