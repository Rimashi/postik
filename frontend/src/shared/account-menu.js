// Header-only updates: do not replace the article or change scroll position.
export function applyAccountMenu(root, open) {
    const panel=root.querySelector('#account-menu');
    if(panel) panel.hidden=!open;
    root.querySelector('.avatar-button')?.setAttribute('aria-expanded',String(open));
}
