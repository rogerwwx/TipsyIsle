import { useEffect, useState } from 'react';
import { backgroundControl } from '../core/android-generation';
import { SettingsSection } from './SettingsPrimitives';

export function AndroidBackgroundSettings() {
    const [status, setStatus] = useState<Awaited<ReturnType<typeof backgroundControl>>>();
    const [error, setError] = useState('');
    useEffect(() => {
        let active = true, revision = 0;
        const refresh = () => {
            if (document.hidden) return;
            const current = ++revision;
            void backgroundControl('status').then(value => {
                if (active && current === revision) { setStatus(value); setError(''); }
            }, () => { if (active && current === revision) setError('暂时无法读取系统状态。'); });
        };
        refresh();
        window.addEventListener('focus', refresh);
        document.addEventListener('visibilitychange', refresh);
        return () => { active = false; window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
    }, []);
    const open = (action: 'notifications' | 'battery' | 'details') => {
        void backgroundControl(action).then(value => { setStatus(value); setError(''); }, () => setError('系统未能打开此项，请从系统设置进入微醺屿的应用详情。'));
    };
    return <SettingsSection title="后台运行与防断流" description="生成期间会临时显示进度通知，任务结束后自动移除。">
        <p className="ttm-settings-note" aria-live="polite">{status ? `生成通知：${status.notifications ? '已开启' : '未开启'} · 系统电池优化：${status.unrestricted ? '已豁免' : '未豁免'}` : '正在读取系统状态…'}</p>
        <p className="ttm-settings-note">小米澎湃、OPPO、vivo 等手机请允许通知，将微醺屿的电池策略设为「无限制」，并在应用详情允许后台运行或自启动。系统强行停止应用或断网仍会中断生成。</p>
        <div className="ttm-app-update-buttons">{([['notifications', '通知权限'], ['battery', '电池优化'], ['details', '应用详情 / 自启动']] as const).map(([action, title]) => <button key={action} type="button" className="ttm-btn-secondary" onClick={() => open(action)}>{title}</button>)}</div>
        {error && <p role="status" className="ttm-settings-note">{error}</p>}
    </SettingsSection>;
}
