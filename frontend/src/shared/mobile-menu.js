import { icon } from './html.js';

// Keep the main DOM intact and compensate for iOS-style fixed-body scroll lock.
export function applyMobileMenu(root, open, savedScroll = 0, restoreFocus = true) {
    const burger = root.querySelector('.burger');
    const panel = root.querySelector('#mobile-menu');
    const scrim = root.querySelector('.mobile-menu-scrim');
    if (!burger || !panel || !scrim) return savedScroll;
    if (open) {
        savedScroll = window.scrollY;
        document.body.style.setProperty('--menu-scroll', `-${savedScroll}px`);
        document.documentElement.classList.add('mobile-menu-open');
    } else {
        document.documentElement.classList.remove('mobile-menu-open');
        document.body.style.removeProperty('--menu-scroll');
    }
    panel.hidden = !open;
    scrim.hidden = !open;
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Закрыть меню' : 'Открыть меню');
    burger.innerHTML = icon(open ? 'close' : 'menu');
    for (const element of root.querySelectorAll('main, .site-footer, .back-top')) element.inert = open;
    if (!open) {
        window.scrollTo({top:savedScroll, left:0, behavior:'instant'});
        if (restoreFocus) burger.focus({preventScroll:true});
    }
    return savedScroll;
}
