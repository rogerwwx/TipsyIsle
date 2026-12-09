export const peerTimeoutMs = route => route === 'exchange' ? 120_000 : 20_000;
export const peerTimeoutMessage = route => route === 'exchange'
    ? '同步数据传输超过 2 分钟。请让两台设备保持在同一局域网，再点「立即同步」。'
    : '等待对端响应超过 20 秒。请确认对端已开启局域网互通。';
