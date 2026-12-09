/** 将内联 data:image 头像转为单份可复用的短 Blob URL（大图后台降采样缩略图），避免在每楼 DOM 中重复写入兆字节 Base64。 */
export interface AvatarUrlCache {
    resolve(source: string | undefined, onUpgrade?: (nextUrl: string) => void): string | undefined;
    prune(activeSources: Iterable<string | undefined>): void;
    clear(): void;
}

const THUMBNAIL_THRESHOLD_BYTES = 24 * 1024;
const THUMBNAIL_SIZE_PX = 128;

export function decodeImageDataUrl(dataUrl: string): Blob | undefined {
    const comma = dataUrl.indexOf(',');
    if (comma < 0) return undefined;
    const header = dataUrl.slice(0, comma);
    const mimeMatch = /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?$/i.exec(header);
    if (!mimeMatch) return undefined;
    const mime = mimeMatch[1];
    const body = dataUrl.slice(comma + 1);
    if (/;base64$/i.test(header)) {
        const binary = atob(body);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], { type: mime });
}

async function createAvatarThumbnail(blob: Blob): Promise<Blob | undefined> {
    if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return undefined;
    const bitmap = await createImageBitmap(blob);
    try {
        if (bitmap.width <= THUMBNAIL_SIZE_PX && bitmap.height <= THUMBNAIL_SIZE_PX) return undefined;
        const canvas = document.createElement('canvas');
        canvas.width = THUMBNAIL_SIZE_PX;
        canvas.height = THUMBNAIL_SIZE_PX;
        const ctx = canvas.getContext('2d');
        if (!ctx) return undefined;
        const scale = Math.max(THUMBNAIL_SIZE_PX / bitmap.width, THUMBNAIL_SIZE_PX / bitmap.height);
        const drawW = bitmap.width * scale;
        const drawH = bitmap.height * scale;
        ctx.drawImage(bitmap, (THUMBNAIL_SIZE_PX - drawW) / 2, (THUMBNAIL_SIZE_PX - drawH) / 2, drawW, drawH);
        const encoded = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp', 0.85));
        if (encoded && encoded.size > 0 && encoded.size < blob.size) return encoded;
        const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
        return png && png.size > 0 && png.size < blob.size ? png : undefined;
    } finally {
        bitmap.close();
    }
}

export function createAvatarUrlCache(): AvatarUrlCache {
    type Entry = { url: string; pending: boolean; listeners: Set<(nextUrl: string) => void> };
    const entries = new Map<string, Entry>();

    const revoke = (url: string) => {
        if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            try { URL.revokeObjectURL(url); } catch {}
        }
    };

    return {
        resolve(source, onUpgrade) {
            if (!source || source === 'default.png') return undefined;
            if (!source.startsWith('data:image/')) return source;
            if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return source;
            const existing = entries.get(source);
            if (existing) {
                if (existing.pending && onUpgrade) existing.listeners.add(onUpgrade);
                return existing.url;
            }
            let blob: Blob | undefined;
            try { blob = decodeImageDataUrl(source); } catch { return source; }
            if (!blob) return source;
            const initialUrl = URL.createObjectURL(blob);
            const shouldDownscale = blob.size > THUMBNAIL_THRESHOLD_BYTES && typeof createImageBitmap === 'function';
            const entry: Entry = { url: initialUrl, pending: shouldDownscale, listeners: new Set() };
            if (shouldDownscale && onUpgrade) entry.listeners.add(onUpgrade);
            entries.set(source, entry);
            if (shouldDownscale) {
                void createAvatarThumbnail(blob).then(thumb => {
                    entry.pending = false;
                    if (!thumb || entries.get(source) !== entry) { entry.listeners.clear(); return; }
                    const thumbUrl = URL.createObjectURL(thumb);
                    const oldUrl = entry.url;
                    entry.url = thumbUrl;
                    for (const listener of entry.listeners) {
                        try { listener(thumbUrl); } catch {}
                    }
                    entry.listeners.clear();
                    revoke(oldUrl);
                }).catch(() => {
                    entry.pending = false;
                    entry.listeners.clear();
                });
            }
            return initialUrl;
        },
        prune(activeSources) {
            const active = new Set<string>();
            for (const item of activeSources) if (item) active.add(item);
            for (const [key, entry] of entries) {
                if (!active.has(key)) {
                    entry.listeners.clear();
                    revoke(entry.url);
                    entries.delete(key);
                }
            }
        },
        clear() {
            for (const entry of entries.values()) {
                entry.listeners.clear();
                revoke(entry.url);
            }
            entries.clear();
        },
    };
}
