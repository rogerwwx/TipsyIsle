const voidTags = new Set('area base br col embed hr img input link meta param source track wbr statusplaceholderimpl'.split(' '));
const omitted = new Set('head style script template svg iframe canvas noscript think thinking updatevariable tipsy-lumina draft writing_grading_criteria writing_covenant writing_style_sub background_context update_analysis json_patch pic'.split(' '));
const blocks = new Set('p div li br hr tr section article summary now_plot scene_time'.split(' '));
const presentationTags = new Set('html body div span p br hr section main header footer article aside nav figure figcaption details summary table thead tbody tfoot tr th td ul ol li dl dt dd h1 h2 h3 h4 h5 h6 a b strong i em u s small sub sup label font center pre code button time meter progress img'.split(' '));
const presentationOnly = new Set('head style script svg template iframe canvas noscript tipsy-lumina'.split(' '));
const tokens = /<!--[\s\S]*?(?:-->|$)|<!doctype\b[^>]*>|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/gi;

function decodeEntities(text: string) {
    const named: Record<string,string> = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
    return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi,(original,key:string)=>{
        if (key[0] !== '#') return named[key.toLowerCase()];
        const value = key[1].toLowerCase()==='x' ? parseInt(key.slice(2),16) : Number(key.slice(1));
        return value>0 && value<=0x10ffff && !(value>=0xd800 && value<=0xdfff) ? String.fromCodePoint(value) : original;
    });
}

export interface HistoryPolicy { markup: boolean; hidden: string[] }
export function bypassedHistoryCards(settings: Record<string,unknown>): string[] {
    const ids = settings['memory.history_bypass_cards'];
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}
export function historyPolicy(settings: Record<string,unknown>, cardId: string): HistoryPolicy {
    if (bypassedHistoryCards(settings).includes(cardId)) return {markup:false,hidden:[]};
    const custom = String(settings['memory.history_hidden_tags'] ?? '').split(/[,，]/).map(tag=>tag.trim().toLowerCase()).filter(tag=>/^[a-z][a-z0-9_:-]{0,63}$/.test(tag));
    return {markup:settings['memory.compact_history_markup'] !== false, hidden:[...new Set([
        ...(settings['memory.hide_history_drafts'] === false ? [] : ['draft','thinking','think','thought']),
        ...(settings['memory.hide_history_patches'] === false ? [] : ['update','updatevariable','json_patch']), ...custom])]};
}

function withoutClosedBlocks(text: string, hidden: string[]) {
    if (!hidden.length || !text.includes('</')) return text;
    const stack: {name:string; start:number}[] = [];
    let from = 0, output = '';
    for (const token of text.matchAll(tokens)) {
        const name = token[2]?.toLowerCase();
        if (!name || !hidden.includes(name) || token[0].endsWith('/>')) continue;
        if (!token[1]) stack.push({name,start:token.index!});
        else if (stack.at(-1)?.name === name) {
            const open = stack.pop()!;
            if (!stack.length) { output += text.slice(from,open.start); from = token.index! + token[0].length; }
        } else stack.length = 0;
    }
    return from ? output + text.slice(from) : text;
}

export function workingHistoryText(content: string, depth: number, policy: HistoryPolicy) {
    if (depth < 2) return content;
    const text = withoutClosedBlocks(content,policy.hidden);
    if (!policy.markup) return text;
    if (/```(?:css|javascript|js|typescript|svg|html|xml)\b|data:[\w.+/-]+;base64,|<!--|<!doctype\b|&lt;(?:html|div|script|style|svg|iframe)\b/i.test(text)) return narrativeText(text,true);
    for (const token of text.matchAll(tokens)) {
        const tag = token[2]?.toLowerCase();
        if (tag && (presentationTags.has(tag)||presentationOnly.has(tag)||voidTags.has(tag))) return narrativeText(text,true);
    }
    return text;
}

export function narrativeText(content: string, presentationMode = false) {
    const markup = /&lt;(?:!doctype|html|div|script|style|svg|now_plot|iframe)\b/i.test(content) ? decodeEntities(content) : content;
    const taggedScene = /<(?:now_plot|dream_plot)\b/i.test(markup);
    const source = markup.replace(/```(?:css|javascript|js|typescript|svg)\b[^\n]*\n[\s\S]*?(?:```|$)/gi,'\n')
        .replace(/```(?:html|xml)\s*\n([\s\S]*?)(?:```|$)/gi,'$1');
    const fragments:string[] = [], hidden:string[] = [];
    let offset=0, hiddenStart=0;
    for (const match of source.matchAll(tokens)) {
        if (!hidden.length) fragments.push(source.slice(offset,match.index));
        offset=match.index!+match[0].length;
        if (!match[2]) continue;
        const tag=match[2].toLowerCase();
        const insideOmitted = hidden.length > 0;
        if (match[1]) {
            const pos=hidden.lastIndexOf(tag);
            if (pos>=0) hidden.length=pos;
        } else if (hidden.length && ['style','script'].includes(hidden[0]) && tag!==hidden[0]) continue;
        else if (!voidTags.has(tag) && !match[0].endsWith('/>') && (hidden.length || (presentationMode ? presentationOnly : omitted).has(tag) || !presentationMode && taggedScene && ['update','action','summary'].includes(tag)
            || (!presentationMode || presentationTags.has(tag)) && /\s(?:hidden(?=[\s=>/])|aria-hidden\s*=\s*["']?true\b|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden))/i.test(match[0]))) {
            if (!hidden.length) hiddenStart = match.index!;
            hidden.push(tag);
        }
        if (!hidden.length && !insideOmitted && presentationMode && !presentationTags.has(tag) && !presentationOnly.has(tag) && !voidTags.has(tag)) fragments.push(match[0]);
        else if (!hidden.length && (blocks.has(tag) || presentationMode && /^(?:td|th|dt|dd|h[1-6])$/.test(tag))) fragments.push('\n');
    }
    if (!hidden.length) fragments.push(source.slice(offset));
    else if (presentationMode) fragments.push(source.slice(hiddenStart));
    return decodeEntities(fragments.join('')).replace(/!\[([^\]\n]*)\]\(\s*data:[^)]*\)/gi,'$1')
        .replace(/data:[\w.+/-]+(?:;[\w=.+-]+)*;base64,[A-Za-z0-9+/=_-]+(?:\r?\n[A-Za-z0-9+/=_-]{32,})*/gi,' ')
        .replace(/[\t ]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
