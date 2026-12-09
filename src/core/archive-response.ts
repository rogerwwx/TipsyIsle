import { diagnosticLabel, recordDiagnostic } from './diagnostics';

export class ArchiveTruncation extends Error {}

export function jsonTailMissing(text: string, error: unknown) {
    if (!/^[{\[]/.test(text) || !(error instanceof SyntaxError)) return false;
    const position = /(?:position|column) (\d+)/i.exec(error.message);
    return /unexpected end|end of (?:json|data|input)|unterminated string/i.test(error.message)
        || !!position && Number(position[1]) >= text.length;
}

export function archiveFailure(code: string, message: string, body = ''): never {
    const excerpt = body.replace(/(?:"(?:api[_-]?key|authorization|password|access_token)"\s*:\s*"[^"]*"?|data:[^\s"']+|Bearer\s+[^\s"']+|[A-Za-z0-9+/=_-]{32,})/gi,'[已省略]').trim().slice(-120);
    recordDiagnostic('生成','场景归档','失败',{code, detail:excerpt ? `响应末段：${diagnosticLabel(excerpt)}` : undefined});
    throw code === 'ARCHIVE_LENGTH' || code === 'ARCHIVE_TRUNCATED_JSON' ? new ArchiveTruncation(message) : new Error(message);
}

export function parseArchiveResponse(content: string, finishReason?: string) {
    if (/^(length|max_tokens|max_output_tokens)$/i.test(finishReason ?? '')) archiveFailure('ARCHIVE_LENGTH','摘要输出被截断（达到回复上限）；本批未保存。',content);
    if (/^(content_filter|safety|refusal|blocked|prohibited_content)$/i.test(finishReason ?? '')) archiveFailure('ARCHIVE_FILTER','摘要触发内容拦截；本批未保存。');
    const text = content.trim();
    if (!text) archiveFailure('ARCHIVE_EMPTY','中转站返回空响应或没有摘要正文；本批未保存。');
    if (text.startsWith('<')) archiveFailure('ARCHIVE_HTML','摘要连接返回 HTML 或标记文本，而非 JSON；请检查接口地址。');
    const json = text.startsWith('```') ? text.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'').trim() : text;
    try { return JSON.parse(json); } catch (error) {
        if (jsonTailMissing(json,error)) archiveFailure('ARCHIVE_TRUNCATED_JSON','摘要不是完整的 JSON：尾部被截断；本批未保存。',json);
        archiveFailure('ARCHIVE_INVALID_JSON','摘要不是完整的 JSON，可能中途截断或夹带了说明；本批未保存。',json);
    }
}
