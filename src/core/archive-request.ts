export function archiveRequestDeadline(parent: AbortSignal) {
    const controller = new AbortController();
    const signal = AbortSignal.any([parent, controller.signal]);
    const expire = (message: string) => controller.abort(new DOMException(message, 'TimeoutError'));
    const total = setTimeout(() => expire('单次请求已达 240 秒'), 240_000);
    let idle: ReturnType<typeof setTimeout>;
    const received = () => {
        clearTimeout(idle);
        if (!signal.aborted) idle = setTimeout(() => expire('连续 120 秒未收到数据'), 120_000);
    };
    received();
    return { signal, received, close() { clearTimeout(total); clearTimeout(idle); } };
}
