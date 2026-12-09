const limit = 16 * 1024;

export function createEnvelopeStream<T extends {warnings:string[]}>(turn: string, tag:string, version:number, decode:(text:string)=>T) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(turn)) throw new Error('无效的本轮标记');
    const opening = `<${tag} v="${version}" turn="${turn}">`;
    const closing = `</${tag}>`;
    let prose = '', separator = '', buffered = '', json = '', fence = '', literal = '', blockSeparator = '';
    let lineStart = true, quoted = false, capturing = false, inString = false, escaped = false;
    let overflow = false, done = false, blocks = 0;
    let direction: T | undefined, warning: string | undefined;

    function emit(text: string) {
        prose += separator + text;
        separator = '';
    }

    function closeBlock() {
        if (blocks > 1) warning = '本轮有多个分镜块，无法确定采用哪一份';
        else if (overflow || new TextEncoder().encode(json).length > limit) warning = '分镜超过 16 KiB，已保留原始响应';
        else {
            try { direction = decode(json); }
            catch { warning = '分镜 JSON 不符合 v2 协议，已保留原始响应'; }
        }
        capturing = false;
        json = '';
        lineStart = false;
    }

    function scan(chunk: string, final = false) {
        const text = buffered + chunk;
        buffered = '';
        let offset = 0;
        while (offset < text.length) {
            const char = text[offset];
            if (capturing) {
                if (!inString && char === '<') {
                    if (text.startsWith(closing, offset)) {
                        offset += closing.length;
                        closeBlock();
                        continue;
                    }
                    if (!final && text.length - offset < closing.length && closing.startsWith(text.slice(offset))) break;
                }
                if (escaped) escaped = false;
                else if (inString && char === '\\') escaped = true;
                else if (char === '"') inString = !inString;
                if (json.length < limit) json += char;
                else overflow = true;
                offset++;
                continue;
            }
            if (blockSeparator) {
                if (char !== '\n' && char !== '\r') separator = blockSeparator;
                blockSeparator = '';
            }
            if (char === '\n' || char === '\r') {
                if (!final && char === '\r' && offset + 1 === text.length) break;
                prose += separator;
                separator = text.startsWith('\r\n', offset) ? '\r\n' : char;
                offset += separator.length;
                lineStart = true;
                quoted = false;
                continue;
            }
            if (lineStart && !literal) {
                const head = text.slice(offset);
                if (!final && /^ {0,3}(?:`+|~+)?$/.test(head)) break;
                const marker = /^ {0,3}(`{3,}|~{3,})/.exec(head);
                if (marker && (!fence || marker[1].startsWith(fence))) {
                    const end = head.search(/[\r\n]/);
                    if (end < 0 && !final) break;
                    const line = end < 0 ? head : head.slice(0, end);
                    if (!fence) fence = marker[1];
                    else if (!line.slice(marker[0].length).trim()) fence = '';
                    emit(line);
                    offset += line.length;
                    lineStart = false;
                    continue;
                }
                quoted = /^ {0,3}>/.test(head);
            }
            lineStart = false;
            if (!fence && !quoted && char === '<') {
                if (!literal && text.startsWith(opening, offset)) {
                    blocks++;
                    capturing = true;
                    overflow = inString = escaped = false;
                    blockSeparator = separator;
                    separator = '';
                    offset += opening.length;
                    continue;
                }
                const rest = text.slice(offset);
                if (!final && !literal && rest.length < opening.length && opening.startsWith(rest)) break;
                const tag = /^<(\/?)(pre|code|script|style|textarea|template)(?=[\s/>])[^<>]*>/i.exec(rest);
                if (tag) {
                    if (tag[1] && literal === tag[2].toLowerCase()) literal = '';
                    else if (!tag[1] && !literal && !tag[0].endsWith('/>')) literal = tag[2].toLowerCase();
                    emit(tag[0]);
                    offset += tag[0].length;
                    continue;
                }
                if (!final && /^<\/?[a-z]*(?:\s[^<>]*)?$/i.test(rest) && ['pre','code','script','style','textarea','template'].some(name => name.startsWith(rest.replace(/^<\/?/, '').toLowerCase()) || new RegExp(`^</?${name}\\s`, 'i').test(rest))) break;
            }
            const end = text.slice(offset + 1).search(/[<\r\n]/);
            const next = end < 0 ? text.length : offset + 1 + end;
            emit(text.slice(offset, next));
            offset = next;
        }
        buffered = text.slice(offset);
    }
    function append(chunk: string) {
        if (done) throw new Error('拆流已结束');
        scan(chunk);
        return prose;
    }
    function finish(cancelled = false, reason?: string): {prose:string;warning?:string;direction?:T} {
        if (done) throw new Error('拆流已结束');
        done = true;
        scan('', true);
        prose += separator;
        if (cancelled && blocks) warning = '生成已取消，不提交分镜或场记';
        else if (reason === 'length' || reason === 'MAX_TOKENS') {
            const message = '回复达到最大输出长度，可调高最大回复长度（Max Tokens）';
            if (direction && !warning && !capturing) direction.warnings.push(message);
            else warning = message + '。' + (warning ?? '未收到完整分镜');
        }
        else if (capturing || (!blocks && reason)) {
            const ended = reason === 'stop' ? '模型正常结束' : reason ? `模型结束（${reason}）` : '接口未提供结束原因';
            warning = `${ended}，${capturing ? '分镜缺少闭合标签' : '未收到本轮分镜块'}`;
        }
        return warning ? { prose, warning } : direction ? { prose, direction } : { prose };
    }
    return { append, finish };
}

