let initialization: Promise<void> | undefined;

/** 在创建作者页面前启用静态资源缓存，失败时保留浏览器原有加载方式。 */
export function initializeAuthorResourceCache(): Promise<void> {
    return initialization ??= (async () => {
        if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
        const workers = navigator.serviceWorker;
        const workerUrl = new URL('/author-resource-cache.js', location.href).href;
        const registration = workers.register(workerUrl, { scope: '/', updateViaCache: 'none' });
        if (workers.controller?.scriptURL === workerUrl) {
            void registration.catch(error => console.warn('互动资源缓存更新失败，继续使用已有版本', error));
            return;
        }
        await new Promise<void>(resolve => {
            const finish = () => {
                clearTimeout(timer);
                workers.removeEventListener('controllerchange', changed);
                resolve();
            };
            const changed = () => { if (workers.controller?.scriptURL === workerUrl) finish(); };
            const timer = setTimeout(finish, 2000);
            workers.addEventListener('controllerchange', changed);
            void registration.then(changed, finish);
        });
    })().catch(error => { console.warn('互动资源缓存未启用，继续使用浏览器缓存', error); });
}
