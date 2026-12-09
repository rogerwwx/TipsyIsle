import type { ProseAnchorSpec } from '../../packages/plugin-sdk/index.js';
import { findSandboxParagraphAnchor } from '../sandbox/sandbox-media-shim';

export function matchReaderFilm(frames: HTMLIFrameElement[], anchor: ProseAnchorSpec | undefined, observe: (doc: Document) => void) {
    if (!(anchor?.kind === 'marker' || anchor?.kind === 'paragraph' && anchor.excerpt)) return null;
    for (const frame of frames) {
        let doc: Document | null;
        try { doc = frame.contentDocument; } catch { continue; }
        if (!doc?.body) continue;
        observe(doc);
        const after = findSandboxParagraphAnchor(doc, anchor, { readerOnly: true });
        if (after?.parentNode) return { frame, doc, after };
    }
    return null;
}
