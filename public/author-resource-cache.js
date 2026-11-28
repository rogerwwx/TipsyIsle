const CACHE_NAME = 'tipsy-author-resources-v1';
const MAX_ENTRIES = 64;
const MAX_RESOURCE_BYTES = 8 * 1024 * 1024;
const RECHECK_MS = 5 * 60 * 1000;
const MAX_CACHE_WRITES = 2;
let cacheWrites = 0;
const checked = new Map();

// 只缓存互动页面的外部静态资源，本地接口和模型请求沿用原来的网络行为。
function canCache(request) {
    const url = new URL(request.url);
    return request.method === 'GET' && url.protocol === 'https:' && url.origin !== self.location.origin
        && !url.username && !url.password && !request.headers.has('authorization') && !request.headers.has('range')
        && (request.credentials !== 'include' || request.mode === 'no-cors')
        && !['no-store', 'reload', 'no-cache'].includes(request.cache)
        && !/(?:^|\/)(?:api|v1|v2|oauth|auth)(?:\/|$)/i.test(url.pathname)
        && (['script', 'style', 'image', 'font'].includes(request.destination)
            || !request.destination && /\.(?:m?js|css|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|wasm|html?)$/i.test(url.pathname));
}

function canStore(response) {
    return response.status === 200 && !/\b(?:no-store|private)\b/i.test(response.headers.get('cache-control') ?? '')
        && Number(response.headers.get('content-length') ?? 0) <= MAX_RESOURCE_BYTES;
}

async function store(request, response) {
    if (!canStore(response)) return;
    let timer;
    try {
        // 分块响应可能没有 Content-Length，同样限制实际缓存体积。
        const chunks = [];
        const reader = response.body?.getReader();
        if (reader) {
            let bytes = 0;
            let expired = false;
            timer = setTimeout(() => { expired = true; void reader.cancel().catch(() => {}); }, 15000);
            while (true) {
                const part = await reader.read();
                if (expired) return;
                if (part.done) break;
                bytes += part.value.byteLength;
                if (bytes > MAX_RESOURCE_BYTES) {
                    void reader.cancel().catch(() => {});
                    return;
                }
                chunks.push(part.value);
            }
        }
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, new Response(new Blob(chunks), { status: response.status, statusText: response.statusText, headers: response.headers }));
        const keys = await cache.keys();
        await Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES)).map(key => cache.delete(key)));
    } catch { /* 缓存空间不足或不可写时，继续使用正常网络响应。 */ }
    finally { clearTimeout(timer); }
}

async function download(request, event) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const options = { cache: 'no-cache', signal: controller.signal };
    // 匿名 CORS 响应可以检查状态和缓存限制；不支持 CORS 的站点保留原始加载方式。
    const response = request.mode === 'no-cors'
        ? fetch(request, { ...options, mode: 'cors', credentials: 'omit' })
            .then(response => response.ok ? response : fetch(request, options)).catch(() => fetch(request, options))
        : fetch(request, options);
    try {
        const result = await response;
        if (cacheWrites < MAX_CACHE_WRITES && canStore(result)) {
            cacheWrites++;
            event.waitUntil(store(request, result.clone()).finally(() => { cacheWrites--; }));
        }
        return result;
    } finally { clearTimeout(timer); }
}

async function cachedResponse(event) {
    const request = event.request;
    let cached;
    try { cached = await (await caches.open(CACHE_NAME)).match(request); } catch { /* 无持久缓存时照常联网。 */ }
    if (!cached) return download(request, event);
    // 立即显示已下载内容，更新成功后下次载入生效；断网不会丢弃已有副本。
    if (cacheWrites < MAX_CACHE_WRITES && Date.now() - (checked.get(request.url) ?? 0) >= RECHECK_MS) {
        checked.delete(request.url); checked.set(request.url, Date.now());
        if (checked.size > MAX_ENTRIES) checked.delete(checked.keys().next().value);
        event.waitUntil(download(request, event).then(response => response.body?.cancel()).catch(() => { checked.delete(request.url); }));
    }
    return cached;
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
    if (canCache(event.request)) event.respondWith(cachedResponse(event));
});
