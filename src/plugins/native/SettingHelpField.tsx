import { cloneElement, useId, useState, type ReactElement } from 'react';

export function SettingHelpField({ label, description, check, children }: {
    label: string; description?: string; check?: boolean; children: ReactElement;
}) {
    const id = useId();
    const [open, setOpen] = useState(false);
    return <div className={`ttm-native-field${check ? ' is-check' : ''}`}>
        <span className="ttm-field-label-wrap"><label htmlFor={id}>{label}</label>
            {description && <button type="button" className="ttm-field-help-btn" aria-label={`查看${label}的说明`} aria-expanded={open} aria-controls={`${id}-help`} onClick={() => setOpen(!open)}>?</button>}
        </span>
        {cloneElement(children, { id, 'aria-describedby': open ? `${id}-help` : undefined })}
        {description && <small id={`${id}-help`} hidden={!open} className="ttm-native-setting-help">{description}</small>}
    </div>;
}
