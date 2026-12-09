import { useCallback, useEffect, useState } from 'react';

export function useReadingMode(session: string) {
    const [reading, setReading] = useState(true);
    const restore = useCallback(() => setReading(false), []);
    const compact = useCallback(() => setReading(true), []);
    useEffect(compact, [session, compact]);
    // 禁用滑动或点击空白处自动弹出底部栏，仅保留阅读滚动通知（用于浮标显隐）
    const onReadingActivity = useCallback((_kind?: 'scroll' | 'tap') => {}, []);
    return { reading, restore, compact, onReadingActivity };
}
