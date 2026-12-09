import _ from 'lodash';
import JSON5 from 'json5';
import { jsonrepair } from 'jsonrepair';
import { parseDocument, visit } from 'yaml';
import { findUpdateMarkupBlocks, mvuUpdateStart, scanUpdateMarkup } from './mvu-markup';
import { mvuJsonValue } from './mvu-values';

export type MvuPatch = { op: string; path: string; value?: unknown; from?: string };
const patchFormatErrorName = 'MvuPatchFormatError';
export class MvuPatchFormatError extends Error {
    override name = patchFormatErrorName;
}
export const isMvuPatchFormatError = (error: unknown) => error instanceof Error && error.name === patchFormatErrorName;
export function mvuPatchFormatError(error: unknown): MvuPatchFormatError {
    return new MvuPatchFormatError(error instanceof Error ? error.message : String(error), { cause: error });
}
const own = (object: unknown, key: string) => Object.prototype.hasOwnProperty.call(object, key);
export function mvuPointerParts(value: unknown): string[] {
    if (typeof value !== 'string' || (value !== '' && !value.startsWith('/'))) throw new Error('JSONPatch 路径必须是 JSON Pointer');
    if (/~(?![01])/g.test(value)) throw new Error('JSONPatch 包含无效转义');
    const parts = value === '' ? [] : value.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (parts.some(key => ['__proto__', 'prototype', 'constructor'].includes(key))) throw new Error('JSONPatch 包含非法路径');
    return parts;
}
function location(root: any, parts: string[]): { parent: any; key: string } {
    if (!parts.length) throw new Error('此操作需要非根路径');
    let parent = root;
    for (const part of parts.slice(0, -1)) {
        if (!parent || typeof parent !== 'object' || !own(parent, part)) throw new Error(`JSONPatch 父路径不存在：/${parts.join('/')}`);
        parent = parent[part];
    }
    if (!parent || typeof parent !== 'object') throw new Error('JSONPatch 目标父节点不是对象');
    return { parent, key: parts.at(-1)! };
}
function arrayIndex(parent: any[], key: string, insert = false): number {
    if (insert && key === '-') return parent.length;
    if (!/^(0|[1-9]\d*)$/.test(key)) throw new Error('JSONPatch 数组下标无效');
    const index = Number(key);
    if (index >= parent.length + (insert ? 1 : 0)) throw new Error('JSONPatch 数组下标越界');
    return index;
}
/** Read commands separately so author handlers can inspect them before they are applied. */
export function readMvuPatches(text: string): MvuPatch[] {
    return readMvuPatchBlocks(text).flatMap(block => block.patches);
}
const patchBody = (text: string) => text.trim().replace(/^```(?:json5?|ya?ml)?\s*/i, '').replace(/\s*```$/, '').trim();

function parsePatchYaml(content: string): unknown {
    const document = parseDocument(content);
    if (document.errors.length) throw document.errors[0];
    visit(document, { Scalar(_key, node) {
        if (node.value === null && node.source === '') throw new Error('JSONPatch 包含未填写的值');
    } });
    return document.toJS({ maxAliasCount: 100 });
}

function repairPatchArray(content: string): unknown[] | undefined {
    const token = /\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|./sy;
    const stack: string[] = [], objects: unknown[] = [];
    let start = 0, opened = false, closed = false, separator = false;
    while (token.lastIndex < content.length) {
        const match = token.exec(content)!;
        const part = match[0];
        if (/^\s|^\/\//.test(part) || part.startsWith('/*')) continue;
        if (stack.length) {
            if (part === '{' || part === '[') stack.push(part === '{' ? '}' : ']');
            else if (part === '}' || part === ']') {
                if (stack.pop() !== part) return;
                if (!stack.length) {
                    if (objects.length >= 4096) return;
                    objects.push(mvuJsonValue(JSON5.parse(content.slice(start, token.lastIndex))));
                    separator = false;
                }
            } else if (part === '"' || part === "'") return;
            continue;
        }
        if (closed) return;
        if (part === '[' && !opened && !objects.length) opened = true;
        else if (part === '{') { start = match.index; stack.push('}'); }
        else if (part === ',' && objects.length && !separator) separator = true;
        else if (part === ']' && objects.length) closed = true;
        else return;
    }
    if (stack.length || !objects.length) return;
    const repaired = JSON.parse(jsonrepair(content));
    if (Array.isArray(repaired) && _.isEqual(repaired, objects)) return objects;
}

function normalizePatchValue(value: unknown): MvuPatch[] {
    if (value === null || value === undefined) return [];
    let patches: unknown[] | undefined = Array.isArray(value) ? value : undefined;
    const isOperation = (entry: unknown): entry is MvuPatch => !!entry && typeof entry === 'object'
        && 'op' in entry && typeof entry.op === 'string' && 'path' in entry && typeof entry.path === 'string';
    if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        if (!Object.keys(record).length) return [];
        if (isOperation(value)) return [value];
        for (const key of ['json_patch', 'patches', 'patch', 'operations']) {
            const nested = record[key];
            if (Array.isArray(nested)) { patches = nested; break; }
            if (isOperation(nested)) { patches = [nested]; break; }
        }
    }
    if (patches && patches.length <= 4096) return patches as MvuPatch[];
    throw new Error('JSONPatch 必须是操作数组（最多 4096 项）');
}

export function readMvuPatchPayload(rawText: string, allowEmpty = true): { patches: MvuPatch[]; analysis: string } {
    if (rawText.length > 4 * 1024 * 1024) throw new MvuPatchFormatError('JSONPatch 超过 4 MiB');
    const content = patchBody(rawText);
    if (allowEmpty && (!content || /^(?:\s|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|#[^\r\n]*)*$/.test(content))) return { patches: [], analysis: '' };
    try {
        try {
            const start = content.replace(/^(?:\s|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|#[^\r\n]*)*/, '');
            let parsed: unknown;
            try { parsed = JSON5.parse(content); }
            catch (error) {
                if (/^[\[{]/.test(start) && !/^\s*```ya?ml\b/i.test(rawText)) throw error;
                parsed = parsePatchYaml(content);
            }
            const value: unknown = mvuJsonValue(parsed);
            if (!allowEmpty && (value == null || typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length)) {
                throw new Error('没有找到 JSONPatch 操作数组');
            }
            const analysis = value && typeof value === 'object' && 'analysis' in value && typeof value.analysis === 'string' ? value.analysis : '';
            return { patches: normalizePatchValue(value), analysis };
        } catch (original) {
            const repaired = repairPatchArray(content);
            if (!repaired) throw original;
            return { patches: normalizePatchValue(repaired), analysis: '' };
        }
    } catch (error) { throw mvuPatchFormatError(error); }
}

export function readMvuPatchBlocks(text: string): Array<{ start: number; patches: MvuPatch[] }> {
    const start = mvuUpdateStart(text);
    text = text.slice(start);
    const blocks = findUpdateMarkupBlocks(text, 'patch');
    const tokens = scanUpdateMarkup(text).tokens.filter(token => token.name === 'patch');
    if (blocks.some(block => !block.closed) || tokens.length !== blocks.length * 2
        || blocks.some(block => !block.discarded) && findUpdateMarkupBlocks(text, 'update').some(update => !update.closed
            && blocks.some(block => !block.discarded && block.start >= update.contentStart))) {
        throw new MvuPatchFormatError('JSONPatch 或 UpdateVariable 标签不完整');
    }
    const allPatches: MvuPatch[] = [];
    const result: Array<{ start: number; patches: MvuPatch[] }> = [];
    for (const block of blocks) {
        if (block.discarded) continue;
        const { patches } = readMvuPatchPayload(text.slice(block.contentStart, block.contentEnd));
        allPatches.push(...patches);
        if (allPatches.length > 4096) throw new MvuPatchFormatError('单条消息的 JSONPatch 操作超过 4096 项');
        result.push({ start: start + block.start, patches });
    }
    return result;
}
/** Pure transaction: malformed patches never alter the caller's snapshot. */
export function applyMvuPatches(variables: Record<string, any>, text: string, parsed?: MvuPatch[]): { data: Record<string, any>; changed: boolean; patches: MvuPatch[] } {
    const allPatches = parsed ?? readMvuPatches(text);
    if (allPatches.length > 4096) throw new Error('单条消息的 JSONPatch 操作超过 4096 项');
    const data = structuredClone(variables);
    let root: any = data.stat_data ?? {};
        for (const patch of allPatches) {
            if (!patch || typeof patch !== 'object' || typeof patch.op !== 'string') throw new Error('JSONPatch 操作格式无效');
            if (['add', 'insert', 'replace', 'delta', 'test'].includes(patch.op) && !own(patch, 'value')) throw new Error('JSONPatch 操作缺少 value');
            const parts = mvuPointerParts(patch.path);
            const read = (path: string[]) => {
                let current = root;
                for (const part of path) {
                    if (!current || typeof current !== 'object' || !own(current, part)) throw new Error('JSONPatch 读取的路径不存在');
                    current = current[part];
                }
                return current;
            };
            const remove = (path: string[]) => {
                const { parent, key } = location(root, path);
                if (!own(parent, key)) throw new Error('JSONPatch 删除的路径不存在');
                if (Array.isArray(parent)) parent.splice(arrayIndex(parent, key), 1); else delete parent[key];
            };
            const write = (path: string[], value: unknown, insert: boolean) => {
                if (!path.length) { root = structuredClone(value); return; }
                const { parent, key } = location(root, path);
                if (Array.isArray(parent)) {
                    const i = arrayIndex(parent, key, insert);
                    if (insert) parent.splice(i, 0, structuredClone(value)); else parent[i] = structuredClone(value);
                } else {
                    if (!insert && !own(parent, key)) throw new Error('JSONPatch 替换的路径不存在');
                    parent[key] = structuredClone(value);
                }
            };
            switch (patch.op) {
                case 'add': case 'insert': write(parts, patch.value, true); break;
                case 'replace': write(parts, patch.value, false); break;
                case 'remove': remove(parts); break;
                case 'delta': {
                    const value = read(parts);
                    if (typeof value !== 'number' || typeof patch.value !== 'number' || !Number.isFinite(value + patch.value)) throw new Error('delta 只接受有限数值');
                    write(parts, value + patch.value, false); break;
                }
                case 'move': case 'copy': {
                    const from = mvuPointerParts(patch.from);
                    if (patch.op === 'move' && parts.length > from.length && from.every((p, i) => p === parts[i])) throw new Error('不能将节点移动到其子节点');
                    if (patch.op === 'move' && _.isEqual(from, parts)) { read(from); break; }
                    const value = structuredClone(read(from));
                    if (patch.op === 'move') remove(from);
                    write(parts, value, true); break;
                }
                case 'test': if (!_.isEqual(read(parts), patch.value)) throw new Error('JSONPatch test 条件不成立'); break;
                default: throw new Error(`不支持的 JSONPatch 操作：${patch.op}`);
            }
        }
    if (!root || typeof root !== 'object' || Array.isArray(root)) throw new Error('stat_data 必须保持为对象');
    const changed = allPatches.length > 0 || /<JSONPatch\b/i.test(text);
    if (changed) data.stat_data = root;
    return { data, changed, patches: allPatches };
}
