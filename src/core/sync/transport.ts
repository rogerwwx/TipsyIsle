import { isNativeRuntime, platformFetch } from '../native-runtime';
import { detectRuntimeFlavor } from '../platform-bridge';
import { authToken, type LanStatus, type SealedPacket, type SyncPeer } from './protocol';
import { peerTimeoutMs, peerTimeoutMessage } from './lan-deadline.mjs';

export async function lanControl(action: string, payload: Record<string, unknown> = {}): Promise<LanStatus> {
    if (isNativeRuntime()) return window.__TAURI_INTERNALS__!.invoke('tipsy_lan_control', { action, payload });
    if (await detectRuntimeFlavor() === 'browser-offline') throw new Error('局域网连接需要安装版，或通过 npm start 启动的网页版。');
    const response = await fetch('/api/tipsy-isle/lan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, payload }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? '局域网服务未启动，请重启本地网关');
    return result;
}
export async function requestPeer<T>(peer: Pick<SyncPeer, 'address' | 'secret'>, route: 'hello' | 'exchange', packet?: SealedPacket): Promise<T> {
    const token = await authToken(peer.secret);
    const native = isNativeRuntime();
    const signal = AbortSignal.timeout(peerTimeoutMs(route) + (native ? 0 : 5000));
    try {
        const response = native
        ? await platformFetch(`${peer.address}/${route}`, { method: route === 'hello' ? 'GET' : 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: packet ? JSON.stringify(packet) : undefined, signal })
        : await fetch('/api/tipsy-isle/lan-request', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ address: peer.address, secret: token, route, packet }), signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? `局域网请求失败（HTTP ${response.status}）`);
        return result;
    } catch (error) {
        if (signal.aborted) throw new Error(peerTimeoutMessage(route), { cause: error });
        if (error instanceof TypeError && /failed to fetch|fetch failed|networkerror/i.test(error.message)) {
            throw new Error(`局域网${route === 'hello' ? '握手' : '传输'}未完成，请检查两端的互通开关和网络连接。`, { cause: error });
        }
        throw error;
    }
}
