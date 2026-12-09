import { normalizeTemplateFeatures, templateEntryEnabled } from '../../pipeline/template-features';
import { scopedVariableStore } from '../scoped-variable-store';
import { routeContent } from '../route-message-data';
import { getActiveLorebooks } from './library';
import { getActiveChatMessages } from './queries';
import { workspaceStore } from './state';

const rawCache = { sources: [] as unknown[], required: false };
const routeCache = { sources: [] as unknown[], required: false };
let settingsSource: unknown;
let features = normalizeTemplateFeatures();
let bookSources: unknown[] = [];
let bookFlags = { required: false, document: false };

export function renderFeatures() {
    const settings = scopedVariableStore.getState().extension.EjsTemplate;
    if (settings !== settingsSource) {
        features = normalizeTemplateFeatures(settings);
        settingsSource = settings;
    }
    return features;
}

export function renderBookFlags() {
    const settings = renderFeatures(), books = getActiveLorebooks();
    if (bookSources[0] === books && bookSources[1] === settings) return bookFlags;
    let required = false, document = false;
    if (settings.enabled && settings.render_enabled) outer: for (const book of books) for (const entry of book.entries) {
        if (!/\[RENDER:|@@render_(?:before|after)/.test(entry.comment + '\n' + entry.content) || !templateEntryEnabled(entry, settings)) continue;
        required = true;
        if (/<!doctype\s+html\b|<html\b|<body\b/i.test(entry.content)) { document = true; break outer; }
    }
    bookSources = [books, settings];
    return bookFlags = { required, document };
}

export function requiresMessageTemplates(forPipeline: boolean): boolean {
    const settings = renderFeatures();
    if (!settings.enabled || !settings.render_enabled) return false;
    if (renderBookFlags().required) return true;
    const state = workspaceStore.getState(), messages = getActiveChatMessages(state);
    const metadata = forPipeline ? state.chatMetadata : undefined;
    const cache = forPipeline ? routeCache : rawCache;
    const sources = [messages, metadata];
    if (sources.some((value, index) => value !== cache.sources[index])) {
        cache.required = messages.some(node => forPipeline ? routeContent(node, metadata).includes('<%') || node.extra?.tipsy_template_source : node.content.includes('<%'));
        cache.sources = sources;
    }
    return cache.required;
}
