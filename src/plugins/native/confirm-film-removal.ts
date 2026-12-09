let showing = false;

export function confirmFilmRemoval(): Promise<boolean> {
    if (showing) return Promise.resolve(false);
    const dialog = document.createElement('dialog');
    dialog.className = 'ti-delete-film-dialog';
    dialog.setAttribute('aria-labelledby', 'ti-delete-film-title');
    dialog.setAttribute('aria-describedby', 'ti-delete-film-detail');
    const heading = document.createElement('h3');
    heading.id = 'ti-delete-film-title'; heading.textContent = '删除这张插图？';
    const detail = document.createElement('p');
    detail.id = 'ti-delete-film-detail'; detail.textContent = '将从当前回复移除这张插图及其候选帧。正文和图库原图会保留。';
    const actions = document.createElement('div');
    const cancel = document.createElement('button'), remove = document.createElement('button');
    cancel.type = remove.type = 'button';
    cancel.className = 'ttm-btn-secondary'; cancel.textContent = '取消'; cancel.autofocus = true;
    remove.className = 'ttm-btn-danger'; remove.textContent = '删除';
    actions.append(cancel, remove); dialog.append(heading, detail, actions);
    document.body.append(dialog); showing = true;
    return new Promise<boolean>((resolve, reject) => {
        dialog.addEventListener('close', () => { showing = false; dialog.remove(); resolve(dialog.returnValue === 'remove'); }, { once: true });
        cancel.onclick = () => dialog.close();
        remove.onclick = event => { if (event.isTrusted) dialog.close('remove'); };
        try { dialog.showModal(); } catch (error) { showing = false; dialog.remove(); reject(error); }
    });
}
