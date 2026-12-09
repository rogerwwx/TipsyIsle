import { useState } from 'react';
import { categories, endings, type FactDraft, type SceneFields, type TemporalFact } from '../pipeline/temporal-ledger';
import type { SceneArc } from '../pipeline/scene-arcs';
import type { LedgerEdit } from '../store/workspace/scene-memory';

export const categoryName = { promise: '约定 / 伏笔', relationship: '关系', possession: '物品归属', secret: '秘密', condition: '伤势 / 状态', milestone: '关键节点' };
export const statusName = { active: '进行中', fulfilled: '已兑现', superseded: '已取代', invalidated: '已失效' };
export type EditTarget = { version: string } & ({ type: 'scene'; arc: SceneArc } | { type: 'fact'; fact?: TemporalFact; floor: number; time: string });
const split = (value: string) => value.split(/[、,，]/).map(name => name.trim()).filter(Boolean);

export function LedgerEditor({ target, busy, onCancel, onSave }: { target: EditTarget; busy: boolean; onCancel(): void; onSave(value: LedgerEdit): void }) {
    const arc = target.type === 'scene' ? target.arc : undefined, fact = target.type === 'fact' ? target.fact : undefined;
    const [status, setStatus] = useState<TemporalFact['status']>(fact?.status ?? 'active');
    return <form className="ttm-ledger-form" onSubmit={event => {
        event.preventDefault(); const data = new FormData(event.currentTarget), read = (key: string) => String(data.get(key) ?? '').trim();
        if (arc) {
            const fields: SceneFields = { storyTime: read('time'), location: read('location'), participants: split(read('names')), summary: read('body'),
                verbatimQuotes: arc.verbatimQuotes.map((_, index) => ({ floor: Number(read(`floor${index}`)), speaker: read(`speaker${index}`), quote: read(`quote${index}`) })) };
            onSave({ kind: 'correct', id: arc.id, fields });
        } else {
            const draft: FactDraft = { category: read('category') as FactDraft['category'], storyTime: read('time'), floor: Number(read('floor')), statement: read('body'), entities: split(read('names')) };
            const end = status === 'active' ? null : {status, floor:Number(read('untilFloor')), storyTime:read('untilTime'), reason:read('reason')};
            onSave({ kind: fact ? 'edit' : 'add', id: fact?.id, draft, end });
        }
    }}>
        <h4>{arc ? '修正章节' : fact ? '编辑事实' : '新增事实'}</h4>
        <label>故事时间<input required name="time" maxLength={120} className="ttm-text-input" defaultValue={arc?.time.storyTime ?? (target.type === 'fact' ? target.time : '')} /></label>
        {arc ? <label>地点<input name="location" required maxLength={120} defaultValue={arc.location} className="ttm-text-input" /></label> : <>
            <label>生效楼层<input required name="floor" type="number" min="1" step="1" defaultValue={target.type === 'fact' ? target.floor : 1} className="ttm-text-input" /></label>
            <label>事实类别<select className="ttm-select-input" name="category" defaultValue={fact?.category ?? 'promise'}>{categories.map(key => <option key={key} value={key}>{categoryName[key]}</option>)}</select></label>
        </>}
        <label>{arc ? '在场人物' : '涉及人物或物品'}（用顿号分隔）<input className="ttm-text-input" required name="names" defaultValue={(arc?.participants ?? fact?.entities ?? []).join('、')} /></label>
        <label>{arc ? '场景摘要' : '事实陈述'}<textarea className="ttm-text-input" name="body" required maxLength={arc ? 300 : 320} rows={3} defaultValue={arc?.summary ?? fact?.statement} /></label>
        {!arc && <label>状态<select className="ttm-select-input" value={status} onChange={event => setStatus(event.target.value as TemporalFact['status'])}>{(['active',...endings] as const).map(key => <option key={key} value={key}>{statusName[key]}</option>)}</select></label>}
        {!arc && status !== 'active' && <fieldset><legend>结束记录</legend>
            <label>结束楼层<input name="untilFloor" className="ttm-text-input" required type="number" min="1" defaultValue={fact?.validUntil?.floor} /></label>
            <label>结束时的故事时间<input name="untilTime" className="ttm-text-input" required maxLength={120} defaultValue={fact?.validUntil?.storyTime} /></label>
            <label>原因<input name="reason" className="ttm-text-input" required maxLength={200} defaultValue={fact?.validUntil?.reason} /></label>
        </fieldset>}
        {arc?.verbatimQuotes.map((item, index) => <fieldset key={index}><legend>关键原话 {index + 1}</legend>
            <label>楼层<input className="ttm-text-input" type="number" required min={arc.time.fromFloor} max={arc.time.toFloor} defaultValue={item.floor} name={`floor${index}`} /></label>
            <label>说话人<input className="ttm-text-input" required defaultValue={item.speaker} name={`speaker${index}`} /></label>
            <label>逐字原文<textarea className="ttm-text-input" required maxLength={240} rows={2} defaultValue={item.quote} name={`quote${index}`} /></label>
        </fieldset>)}
        <div className="ttm-ledger-actions"><button type="submit" className="ttm-btn-primary" disabled={busy}>保存</button><button type="button" className="ttm-btn-ghost" disabled={busy} onClick={onCancel}>取消</button></div>
    </form>;
}
