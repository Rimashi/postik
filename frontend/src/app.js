import { listInvitations, listMembers, inviteAuthor, decideInvitation, removeMember, renderInvitations, memberPanel } from './pages/coauthors.js';
import { deleteWork } from './api/work.js';
import { workList, loadWork, resetWork } from './pages/work.js';
import { updatePost } from './api/posts.js';
import { getPost as apiGetPost } from './api/posts.js';
import { uploadImage } from './api/media.js';
import { applyMobileMenu } from './shared/mobile-menu.js';
import { applyAccountMenu } from './shared/account-menu.js';
let mediaPending = false;
let invitations = null, invitationError = '';
import { login as apiLogin, register as apiRegister, logout as apiLogout } from './api/auth.js';
import { updateProfile as apiUpdateProfile } from './api/users.js';
/** Координатор приложения. Страницы чистые: render → строка HTML, действия → единая диспетчеризация. */
import { startRouter, navigate } from './router.js';
import { state, session, postById, comments, loadComments, submitComment, update, updateSession, toggleOffline, authorName, deleteDraft, setRemoteProfile, serverStatus, rememberPost } from './store.js';
import { esc, icon, username } from './shared/html.js';
import { renderHome } from './pages/home.js';
import { renderFeed, feedFilters, resetFeed } from './pages/feed.js';
import { renderArticle, branchHTML } from './pages/article.js';
import { renderEditor, newDraft, openDraft, saveCurrentDraft, updateCurrentDraft, handleEditorInput, changeTopic, initializeEditor, resize, publishDraft, draftList, draft, clearDraft, syncDraft, openServerDraft } from './pages/editor.js';
import { renderLibrary, libraryFilters, download, snapshotMd } from './pages/library.js';
import { authPage, settingsPage, profilePage } from './pages/account.js';
import { renderAdmin, resetAdmin, loadAdmin, adminAction, adminSubmit, isAdmin } from './pages/admin.js';
import { hydrate, forgetPost, loadProfile, refreshHome, loadSocial, loadCollection, changeSocial, followArticleAuthors, followableAuthorIds, myVote, follows, bookmarked } from './store.js';
let editorLoading=false, editorError='';
let current = { page: 'home' }, menuOpen = false, accountOpen = false, mobileSearch = false, toastTimer, modalCallback = null;
const root = document.getElementById('app'), overlay = document.getElementById('overlay-root');
const navigation = [['/', 'Главная'], ['/posts', 'Публикации'], ['/following', 'Подписки']];
function shell() { const logged = session().signedIn; return `<header class="site-header"><div class="header-inner"><a class="brand" href="/" data-link aria-label="Постик: главная"><span class="brand-mark">п<span>•</span></span><span class="brand-text">постик<span class="brand-dot">.</span></span></a><nav class="main-nav" aria-label="Навигация">${navigation.map(([url, label]) => `<a href="${url}" data-link class="${location.pathname === url ? 'active' : ''}">${label}</a>`).join('')}</nav><span class="mobile-page-title">${esc(pageTitle())}</span><div class="header-search" id="header-search"><span class="search-icon">${icon('search')}</span><input id="search-input" type="search" placeholder="Поиск публикаций" value="${esc(feedFilters.search)}" aria-label="Поиск публикаций"><span class="search-key">/</span></div><button class="icon-button mobile-search-button" data-act="toggle-search" aria-label="Поиск">${icon('search')}</button>${logged ? `<a class="primary header-write" href="/editor" data-link data-new-draft>${icon('plus')} <span>Написать</span></a>` : ''}<button class="icon-button theme-switch" data-act="theme" aria-label="Сменить тему">${icon(state().theme === 'dark' ? 'sun' : 'moon')}</button>${logged ? `<button class="avatar-button" data-act="account" aria-label="Аккаунт" aria-expanded="false" aria-controls="account-menu">${esc(authorName().slice(0, 1).toUpperCase())}</button>` : `<a href="/login" data-link class="outline header-login">Войти</a>`}<button class="icon-button burger" data-act="menu" aria-label="Меню" aria-controls="mobile-menu" aria-expanded="false">${icon('menu')}</button></div>${logged ? `<div class="account-menu" id="account-menu" hidden><div class="account-menu-head"><strong>${esc(authorName())}</strong><small>Профиль Постика</small></div>${[['/users/' + encodeURIComponent(username(authorName())), 'Мой профиль'], ['/my-posts', 'Мои публикации'], ['/coauthorship', 'Соавторство'], ['/bookmarks', 'Закладки'], ['/offline', 'Офлайн-подборки'], ['/settings', 'Настройки профиля'], ...(isAdmin() ? [['/moderation', 'Администрирование']] : [])].map(([url, title]) => `<a href="${url}" data-link>${title}</a>`).join('')}<button data-act="logout">Выйти из аккаунта ${icon('log')}</button></div>` : ''}</header><div class="mobile-search-panel ${mobileSearch ? 'open' : ''}" id="mobile-search-panel"><input type="search" id="mobile-search-input" placeholder="Найти публикацию" value="${esc(feedFilters.search)}" aria-label="Мобильный поиск"></div><div class="mobile-menu-scrim" data-act="close-menu" hidden aria-hidden="true"></div><nav id="mobile-menu" class="mobile-dropdown" aria-label="Мобильное меню" hidden>${navigation.map(([url, label]) => `<a href="${url}" data-link>${label}</a>`).join('')}${logged ? `<a href="/bookmarks" data-link>Закладки</a><a href="/my-posts" data-link>Мои публикации</a><a href="/coauthorship" data-link>Соавторство</a><a href="/offline" data-link>Офлайн-подборки</a><a href="/editor" data-link data-new-draft>Написать публикацию</a>${isAdmin() ? '<a href="/moderation" data-link>Администрирование</a>' : ''}<button data-act="logout">Выйти из аккаунта</button>` : `<a href="/login" data-link>Войти</a><a href="/register" data-link>Зарегистрироваться</a>`}</nav><main id="main" class="main-container" tabindex="-1"></main><footer class="site-footer">ПОСТИК / ЕСТЬ ЧТО ОБСУДИТЬ <span>✳</span></footer><button id="back-top" class="back-top" data-act="top" title="К началу">${icon('up')}</button>`; }
// Opening navigation must not recreate main (it contains drafts, focus and scroll state).
let menuScroll = 0;
function setAccount(open) {
    accountOpen = open;
    applyAccountMenu(root,open);
}

function setMenu(open, restoreFocus = true) {
    if (menuOpen === open) return;
    if (!root.querySelector('#mobile-menu')) return;
    menuOpen = open;
    if (open) {
        setAccount(false);
        mobileSearch = false;
        root.querySelector('.mobile-search-panel')?.classList.remove('open');
    }
    menuScroll = applyMobileMenu(root, open, menuScroll, restoreFocus);
}
function pageTitle() { return ({ home: 'Главная', feed: 'Публикации', following: 'Подписки', bookmarks: 'Закладки', mine: 'Мои публикации', offline: 'Офлайн', editor: 'Редактор', login: 'Вход', register: 'Регистрация', settings: 'Настройки', coauthorship: 'Соавторство', article: 'Статья', profile: 'Профиль', moderation: 'Администрирование' })[current.page] || 'Постик'; }
function renderPage() { switch (current.page) {
    case 'home': return renderHome();
    case 'feed':
    case 'following':
    case 'bookmarks':
    case 'mine': return renderFeed(current.page);
    case 'article': return renderArticle(current.id);
    case 'editor': return !session().signedIn ? '<div class="empty">Войдите, чтобы работать с черновиками. <a href="/login" data-link>Войти</a></div>' : editorLoading ? '<p class="empty">Загрузка материала…</p>' : editorError ? `<p class="notice">${esc(editorError)} <a href="/my-posts" data-link>Мои публикации</a></p>` : renderEditor();
    case 'offline': return renderLibrary();
    case 'profile': return profilePage(current.name);
    case 'settings': return settingsPage();
    case 'coauthorship': return renderInvitations(invitations, invitationError);
    case 'login':
    case 'register': return authPage(current.page);
    case 'moderation': return renderAdmin();
    default: return '<div class="empty"><h1>Страница не найдена</h1><a href="/" data-link>На главную</a></div>';
} }
function pageChanged(route) { if(current.page==='editor'&&!editorLoading&&!editorError) saveCurrentDraft(); setMenu(false, false); closeModal(); current = route; if(route.page === 'coauthorship') { invitations=null; invitationError=''; } accountOpen = false; mobileSearch = false; const commentsRequest = route.page === 'article' ? loadComments(route.id).catch(() => {}) : null; editorLoading=route.page==='editor'&&!!route.id; editorError='';
    if(route.page==='editor'&&!route.id) draft();
    renderAll();
    if(route.page==='editor'&&route.id&&session().signedIn){
        openServerDraft(route.id,()=>current===route).catch(e=>{if(current===route) editorError=e.message;}).finally(()=>{if(current===route){editorLoading=false;refresh(false);}});
    }
    if(route.page==='mine'&&session().signedIn) loadWork().then(()=>{if(current===route) refresh();});
    if (['following','bookmarks','mine'].includes(route.page)) loadCollection(route.page).catch(()=>{}).then(()=>{if(current===route) refresh();});
    if (route.page === 'home') refreshHome().then(() => { if(current===route) refresh(); });
    if (route.page === 'moderation') { resetAdmin(); loadAdmin(() => { if(current===route) refresh(); }); }
    if (route.page === 'coauthorship' && session().signedIn) refreshInvitations(route);
    if (route.page === 'profile') loadProfile(route.name).then(() => { if(current===route) refresh(); });
    if (route.page === 'article') {
        // Подгружаем статью по прямой ссылке и увеличиваем серверный счётчик просмотров.
        // Ошибка не уничтожает каталог/локальные черновики.
        const postRequest = apiGetPost(route.id).then(post => {
            rememberPost(post);
        }).catch(error => { if(error.status===404) forgetPost(route.id); if(current===route) toast(error.message); });
        Promise.all([postRequest, commentsRequest]).then(() => {
            if (current===route) {
                refresh();
                if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
            }
        });
    }
    if (location.hash && location.hash !== '#main')
    requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView()); }
function afterPageRender() { if (current.page === 'mine') {
    const el = document.getElementById('drafts-area');
    if (el)
        el.innerHTML = workList()+draftList();
} if (current.page === 'editor' && !editorLoading && !editorError && session().signedIn)
    initializeEditor(); }
function renderAll() { setMenu(false, false); accountOpen=false; document.documentElement.dataset.postikVersion = '14'; document.documentElement.classList.toggle('dark', state().theme === 'dark'); root.innerHTML = shell(); renderContent();
    const status = serverStatus();
    if (status && !document.getElementById('api-warning')) {
        document.getElementById('main').insertAdjacentHTML('afterbegin', `<p id="api-warning" class="notice" role="status">${esc(status)}</p>`);
    } }
function renderContent(preserve = false) { const main = document.getElementById('main'); if (!main)
    return; const y = window.scrollY; main.innerHTML = renderPage(); afterPageRender(); if (preserve && !menuOpen)
    window.scrollTo({top:y,left:0,behavior:'instant'}); }
function refresh(preserve = true) { renderContent(preserve); }
function toast(message) { const node = document.getElementById('toast'); node.textContent = message; node.classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => node.classList.remove('visible'), 3200); }
function modal(title, body, buttons) { overlay.innerHTML = `<div class="modal-backdrop" data-act="close-modal"><div class="modal-window" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-head"><h2>${esc(title)}</h2><button class="icon-button" data-act="close-modal" aria-label="Закрыть">${icon('close')}</button></div>${body}<div class="modal-buttons">${buttons || ''}</div></div></div>`; document.body.classList.add('modal-open'); }
function closeModal() { overlay.innerHTML = ''; document.body.classList.remove('modal-open'); modalCallback = null; }
function confirmAction(title, message, fn) { modal(title, `<p>${esc(message)}</p>`, `<button class="outline" data-act="close-modal">Отмена</button><button class="primary" data-act="modal-confirm">Подтвердить</button>`); modalCallback = fn; }
function navigateTo(href, newPost = false) { setMenu(false, false); if (current.page === 'editor')
    saveCurrentDraft(); if (newPost) {
    newDraft();
} navigate(href); }
// Update the affected controls, leaving article DOM, selection and reply drafts untouched.
function updateSocialControls(act, id, result) {
    for (const button of document.querySelectorAll(`[data-act="${act}"][data-id]`)) {
        if (String(button.dataset.id)!==String(id)) continue;
        if (act==='vote' || act==='comment-vote') {
            const selected=myVote(id,act==='comment-vote')===Number(button.dataset.dir);
            button.classList.toggle('chosen',selected);
            button.setAttribute('aria-pressed',String(selected));
            if (button.dataset.dir==='1' && button.querySelector('span')) button.querySelector('span').textContent=String(result.score);
        } else if (act==='bookmark') {
            button.classList.toggle('bookmarked',bookmarked(id));
            button.setAttribute('aria-label',bookmarked(id)?'Убрать закладку':'Добавить в закладки');
        } else if(act==='follow') button.textContent=follows(id)?'Вы подписаны':'Подписаться';
    }
}
async function refreshInvitations(route=current) {
    const uid=session().user?.id;
    try { const rows=await listInvitations(); if (current!==route || uid!==session().user?.id) return; invitations=rows; invitationError=''; }
    catch(error) { if (current!==route || uid!==session().user?.id) return; invitationError=error.message; }
    refresh();
}
async function showMembers(id, route=current) {
    const rows=await listMembers(id);
    if(current===route) modal('Соавторы', memberPanel(id,rows), '');
}
async function refreshArticleAfterCollab(id, route) {
    const post=await apiGetPost(id);
    rememberPost(post);
    if(current===route && route.page==='article') refresh();
}
async function handleAction(el, e) {
    const act = el.dataset.act, id = el.dataset.id, value = el.dataset.value;
    if (act?.startsWith('admin-')) return adminAction(el, () => { if(current.page==='moderation') refresh(); }, toast, hydrate);
    switch (act) {
        case 'collab-manage':
        case 'collab-remove':
        case 'collab-decision': {
            const route=current;
            if(el.disabled) break;
            el.disabled=true;
            try {
                if(act==='collab-manage') await showMembers(id, route);
                else if(act==='collab-remove') { await removeMember(id,value); if(route.page==='article') await refreshArticleAfterCollab(id,route); await showMembers(id,route); }
                else { await decideInvitation(id,value); if(current===route) { await refreshInvitations(route); if(route.page==='article') await refreshArticleAfterCollab(id,route).catch(()=>{}); toast('Соавторство обновлено'); } }
            } catch(error) { if(current===route) toast(error.message); }
            finally { el.disabled=false; }
            break;
        }
        case 'collab-edit': {
            const p=postById(id);
            if(p) modal('Редактировать текст', `<form data-form="collab-edit" data-id="${Number(id)}" data-revision="${Number(p.editRevision)}"><label>Текст Markdown<textarea name="content" rows="15" required>${esc(p.content)}</textarea></label><p class="muted">Изменения сразу появятся в опубликованной статье.</p><button class="primary">Сохранить</button></form>`, '');
            break;
        }
        case 'menu':
            setMenu(!menuOpen);
            break;
        case 'close-menu':
            setMenu(false);
            break;
        case 'reload-comments': {
            const route = current;
            const pending = loadComments(route.id);
            refresh();
            try { await pending; } catch (error) { toast(error.message); }
            if (current === route) refresh();
            break;
        }
        case 'account':
            setMenu(false, false);
            if (matchMedia('(max-width:680px)').matches) {
                navigateTo('/users/' + encodeURIComponent(username(authorName())));
            }
            else {
                setAccount(!accountOpen);
            }
            break;
        case 'theme':
            setMenu(false, false);
            update(s => { s.theme = s.theme === 'dark' ? 'light' : 'dark'; });
            document.documentElement.classList.toggle('dark',state().theme==='dark');
            el.innerHTML=icon(state().theme==='dark'?'sun':'moon');
            break;
        case 'toggle-search':
            setMenu(false, false);
            mobileSearch = !mobileSearch;
            document.getElementById('mobile-search-panel').classList.toggle('open', mobileSearch);
            if (mobileSearch)
                document.getElementById('mobile-search-input').focus();
            break;
        case 'logout':
            setMenu(false, false);
            try {
                await apiLogout();
                clearDraft();resetWork();
                updateSession({ signedIn: false, user: null, name: '' });
                renderAll();
                navigateTo('/login');
                toast('Вы вышли из аккаунта');
            } catch (error) { toast(error.message); }
            break;
        case 'follow-authors': {
            if(el.disabled) break;
            const route=current;
            el.disabled=true;
            let subscribed=false;
            try {
                const result=await followArticleAuthors(id);
                if(result && current===route) {
                    const post=postById(id);
                    // The server derives eligible IDs, even if an author was blocked since rendering.
                    subscribed=!!result.author_ids.length && result.author_ids.every(follows);
                    el.classList.toggle('is-following', subscribed);
                    el.textContent=subscribed?'Вы подписаны на всех':(post && followableAuthorIds(post).length?'Подписаться на всех авторов':'Нет доступных авторов');
                    if(!result.author_ids.length) toast('Нет доступных авторов для подписки');
                }
            } catch(error) { if(current===route) toast(error.message); }
            finally {el.disabled=subscribed;}
            break;
        }
        case 'vote':
        case 'bookmark':
        case 'follow': {
            const route=current;
            const kind=({vote:'posts',bookmark:'bookmarks',follow:'follows'})[act];
            el.disabled=true;
            try {
                const result=await changeSocial(kind,id,act==='vote' ? Number(el.dataset.dir) : undefined);
                if(result) updateSocialControls(act,id,result);
                if(current===route && ((act==='follow' && route.page==='following') || (act==='bookmark' && route.page==='bookmarks'))) {
                    await loadCollection(route.page);
                    if(current===route) refresh();
                }
            } catch(error) { toast(error.message); }
            finally {el.disabled=false;}
            break;
        }
        case 'format':
            feedFilters.mode = value;
            refresh();
            break;
        case 'sort':
            feedFilters.sort = value;
            refresh();
            break;
        case 'reset-filters':
            resetFeed();
            refresh();
            break;
        case 'top':
            window.scrollTo({ top: 0, behavior: 'smooth' });
            break;
        case 'download-post': {
            const p = postById(id);
            if (p)
                download((p.title || 'post') + '.md', `# ${p.title}\n\n${p.content || ''}`);
            break;
        }
        case 'share':
            navigator.clipboard?.writeText(location.href).then(() => toast('Ссылка скопирована')).catch(() => toast('Скопируйте адрес из строки браузера'));
            break;
        case 'offline-toggle': {
            const p = postById(id);
            const inserted = toggleOffline(p);
            toast(inserted ? 'Статья добавлена в подборку' : 'Статья удалена из подборок');
            refresh();
            break;
        }
        case 'continue':
            if (!session().signedIn) {
                navigateTo('/login');
                return;
            }
            newDraft(id);
            navigateTo('/editor');
            break;
        case 'reply': {
            const c = comments(current.id).find(x => String(x.id) === String(id));
            if (!c)
                return;
            const slot = el.closest('.comment')?.querySelector('[data-reply-slot]');
            if (slot) {
                slot.innerHTML = `<form data-form="comment" data-post="${c.post}" data-parent="${c.id}" class="reply-form"><textarea name="text" rows="2" placeholder="Ответить @${esc(c.author)}" maxlength="4000" required></textarea><div><button class="primary">Отправить</button><button class="text-btn" type="button" data-act="cancel-reply">Отмена</button></div></form>`;
                slot.querySelector('textarea').focus();
            }
            break;
        }
        case 'cancel-reply':
            el.closest('.reply-form-slot').innerHTML = '';
            break;
        case 'comment-vote': {
            const route=current;
            el.disabled=true;
            try {
                const result=await changeSocial('comments',id,Number(el.dataset.dir));
                if(result && current===route) updateSocialControls(act,id,result);
            } catch(error) { toast(error.message); }
            finally {el.disabled=false;}
            break;
        }
        case 'thread': {
            const list = comments(current.id);
            const c = list.find(x => String(x.id) === String(id));
            if (c) {
                modal('Одна ветка — весь контекст', branchHTML(current.id, id));
                overlay.dataset.root = id;
            }
            break;
        }
        case 'jump-comment': {
            e.preventDefault();
            const target = document.getElementById('comment-' + id);
            if (target)
                target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            break;
        }
        case 'reload-work':
            await loadWork(); if(current.page==='mine') refresh(); break;
        case 'delete-work': {
            if(!window.confirm('Удалить серверный черновик?')) break;
            const route=current;el.disabled=true;
            try{await deleteWork(id,value);await loadWork();if(current===route) refresh();toast('Черновик удалён');}
            catch(error){toast(error.message);}finally{el.disabled=false;}
            break;
        }
        case 'save-work':
        case 'invite-work': {
            if(mediaPending||el.disabled) break;
            const route=current,d=draft();el.disabled=true;
            try { await syncDraft({force:act==='save-work',invite:act==='invite-work'}); if(current===route&&draft()===d){refresh();toast(act==='invite-work'?'Приглашения отправлены':'Черновик сохранён');} }
            catch(error){if(current===route) toast(error.message);}finally{el.disabled=false;}
            break;
        }
        case 'new-draft':
            saveCurrentDraft();
            newDraft();
            navigateTo('/editor');
            break;
        case 'open-draft':
            openDraft(id);
            navigateTo('/editor');
            break;
        case 'delete-draft':
            confirmAction('Удалить черновик?', 'Это действие нельзя отменить.', () => { deleteDraft(id); refresh(); toast('Черновик удалён'); });
            break;
        case 'publish': {
            if (mediaPending) { toast('Дождись загрузки изображения'); break; }
            el.disabled = true;
            const form = document.querySelector('.work-editor-fields');
            if(form) form.disabled=true;
            const result = await publishDraft();
            if(form) form.disabled=false;
            el.disabled = false;
            if (result.error)
                toast(result.error);
            else if(result.review) {toast('Материал отправлен на рассмотрение');navigateTo('/my-posts');}
            else {
                toast('Публикация сохранена в PostgreSQL');
                navigateTo('/posts/' + result.post.id);
            }
            break;
        }
        case 'unlink-parent':
            updateCurrentDraft('parentId', null);
            refresh();
            break;
        case 'remove-cover':
            updateCurrentDraft('coverImage', null);
            refresh();
            break;
        case 'remove-topic':
            changeTopic(el.dataset.name, true);
            break;
        case 'editor-tab': {
            const cols = document.querySelector('.editor-columns');
            cols?.classList.toggle('show-preview', el.dataset.tab === 'preview');
            document.querySelectorAll('.editor-tabs button').forEach(btn => btn.classList.toggle('active', btn === el));
            break;
        }
        case 'download-snapshot': {
            const g = state().offlineCollections.find(x => String(x.id) === String(el.dataset.group));
            const item = g?.items.find(x => String(x.id) === String(id));
            if (item)
                download(item.title + '.md', snapshotMd(item));
            break;
        }
        case 'download-collection': {
            const g = state().offlineCollections.find(x => String(x.id) === String(id));
            if (g)
                download(g.title + '.md', g.items.map(snapshotMd).join('\n---\n\n'));
            break;
        }
        case 'remove-snapshot':
            confirmAction('Удалить сохранённую статью?', 'Копия будет удалена из этой подборки.', () => { update(s => { const group = s.offlineCollections.find(g => String(g.id) === String(el.dataset.group)); if (group)
                group.items = group.items.filter(x => String(x.id) !== String(id)); s.offlineCollections = s.offlineCollections.filter(x => x.items.length); }); refresh(); });
            break;
        case 'remove-collection':
            confirmAction('Удалить подборку?', 'Все локальные копии статей в ней будут удалены.', () => { update(s => { s.offlineCollections = s.offlineCollections.filter(g => String(g.id) !== String(id)); }); refresh(); });
            break;
        case 'rename-collection': {
            const g = state().offlineCollections.find(x => String(x.id) === String(id));
            if (g)
                modal('Переименовать подборку', `<form data-form="rename" data-id="${esc(g.id)}"><input name="title" value="${esc(g.title)}" maxlength="100" required><div class="modal-buttons"><button class="primary">Сохранить</button></div></form>`);
            break;
        }
        case 'reset-library':
            libraryFilters.search = '';
            libraryFilters.date = '';
            refresh();
            break;
        case 'close-modal':
            closeModal();
            break;
        case 'modal-confirm': {
            const f = modalCallback;
            closeModal();
            f?.();
            break;
        }
        default: break;
    }
}
function onClick(e) { if(accountOpen && !e.target.closest('.account-menu,.avatar-button')) setAccount(false); const insert = e.target.closest('[data-insert]'); if (insert) {
    e.preventDefault();
    const area = document.getElementById('post-content');
    if (area) {
        const [before, after = ''] = insert.dataset.insert.split('|');
        const start = area.selectionStart, end = area.selectionEnd;
        area.setRangeText(before + area.value.slice(start, end) + after, start, end, 'end');
        area.dispatchEvent(new Event('input', { bubbles: true }));
        area.focus();
    }
    return;
} const link = e.target.closest('a[data-link]'); if (link && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) {
    e.preventDefault();
    const target = link.getAttribute('href') || '';
    if (!target.startsWith('/'))
        return;
    const newPost = link.hasAttribute('data-new-draft');
    navigateTo(target, newPost);
    return;
} const btn = e.target.closest('[data-act]'); if (btn) {
    if (btn.closest('.modal-backdrop') && btn.classList.contains('modal-backdrop') && e.target !== btn)
        return;
    e.preventDefault();
    handleAction(btn, e);
    return;
} if (mobileSearch && !e.target.closest('.mobile-search-panel,.mobile-search-button')) {
    const field = document.getElementById('mobile-search-input');
    if (!field?.value.trim()) {
        mobileSearch = false;
        document.getElementById('mobile-search-panel')?.classList.remove('open');
    }
} }
function onInput(e) { const el = e.target; if (el.dataset.editor) {
    if (handleEditorInput(el))
        return;
} if (el.id === 'search-input' || el.id === 'mobile-search-input') {
    feedFilters.search = el.value;
    renderContent(true);
    return;
} if (el.id === 'offline-search') {
    libraryFilters.search = el.value;
    refresh();
    document.getElementById('offline-search')?.focus();
    return;
} if (el.id === 'offline-date') {
    libraryFilters.date = el.value;
    refresh();
    return;
} if (el.matches('.comment-form textarea'))
    resize(el); }
async function onChange(e) { const el = e.target; if (el.dataset.filter) {
    feedFilters[el.dataset.filter] = el.value;
    refresh();
    return;
} if (el.id === 'add-tag') {
    const value=el.value;
    const selected=draft()?.tags||[];
    if(value&&!selected.includes(value)) {
        if(selected.length>=5) toast('Не более пяти тегов');
        else { updateCurrentDraft('tags',[...selected,value]); refresh(); }
    }
    el.value='';
    return;
} if (el.id === 'add-topic') {
    changeTopic(el.value);
    return;
 } if (['cover-upload', 'inline-image-import'].includes(el.id) && el.files?.[0]) {
    const file = el.files[0];
    const isCover = el.id === 'cover-upload';
    el.value = '';
    if (mediaPending) { toast('Дождись загрузки предыдущего изображения'); return; }
    const activeDraft = draft();
    const area = document.getElementById('post-content');
    const start = area?.selectionStart;
    const end = area?.selectionEnd;
    const originalText = area?.value;
    mediaPending = true;
    toast('Загружаем изображение…');
    try {
        const saved=await syncDraft();
        if(current.page!=='editor'||draft()!==activeDraft) return;
        const url = await uploadImage(file,saved.serverId);
        if (current.page !== 'editor' || draft() !== activeDraft) return;
        if (isCover) {
            updateCurrentDraft('coverImage', url);
            refresh();
        } else {
            const currentArea = document.getElementById('post-content');
            if (!currentArea) return;
            const unchanged = currentArea.value === originalText;
            currentArea.setRangeText('\n![Изображение](' + url + ')\n',
                unchanged ? start : currentArea.selectionStart,
                unchanged ? end : currentArea.selectionEnd, 'end');
            currentArea.dispatchEvent(new Event('input', { bubbles: true }));
        }
        toast('Изображение загружено');
    } catch (error) { toast(error.message || 'Не удалось загрузить изображение'); }
    finally { mediaPending = false; }
    return;
} if (el.id === 'markdown-import' && el.files?.[0]) {
    el.files[0].text().then(text => { updateCurrentDraft('content', text); refresh(); toast('Markdown импортирован'); });
    return;
} if (el.dataset.interest) {
    const checked=el.checked;
    el.disabled=true;
    try { await changeSocial('interests',el.dataset.interest,checked); }
    catch(error) { el.checked=!checked; toast(error.message); }
    finally {el.disabled=false;}
    return;
} }
async function onSubmit(e) {
    const form = e.target.closest('form[data-form]');
    if (!form)
        return;
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    if(form.dataset.form.startsWith('admin-')) return adminSubmit(form.dataset.form,data,() => { if(current.page==='moderation') refresh(); },toast,hydrate);
    switch (form.dataset.form) {
        case 'collab-invite':
        case 'collab-edit': {
            const route=current, uid=session().user?.id, submit=form.querySelector('button.primary');
            if(submit.disabled) return;
            submit.disabled=true;
            try {
                if(form.dataset.form==='collab-invite') {
                    await inviteAuthor(form.dataset.id,String(data.username).trim());
                    if(current===route && uid===session().user?.id && form.isConnected) await showMembers(form.dataset.id,route);
                } else {
                    const post=await updatePost(form.dataset.id,{content_md:String(data.content), edit_revision:Number(form.dataset.revision)});
                    rememberPost(post);
                    if(current===route && uid===session().user?.id && form.isConnected) { closeModal(); refresh(); toast('Текст обновлён'); }
                }
            } catch(error) { if(current===route) toast(error.message); }
            finally { submit.disabled=false; }
            break;
        }
        case 'comment': {
            if (!session().signedIn) {
                navigateTo('/login');
                return;
            }
            if (!String(data.text || '').trim())
                return;
            const route = current;
            const submit = form.querySelector('button.primary');
            if (submit.disabled) return;
            submit.disabled = true;
            try {
                await submitComment(form.dataset.post, String(data.text).trim(),
                    form.dataset.parent ? Number(form.dataset.parent) : null);
                if (current !== route) return;
                const thread = overlay.querySelector('.thread-list');
                const rootId = overlay.dataset.root;
                refresh();
                if (thread) thread.outerHTML = branchHTML(route.id, rootId);
                toast('Комментарий опубликован');
            } catch (error) {
                if (current === route) toast(error.message || 'Не удалось отправить комментарий');
            } finally { submit.disabled = false; }
            break;
        }
        case 'auth': {
            // Вместо демо-флага вызываем FastAPI. JWT не получаем в JS:
            // сервер отдаёт его через Set-Cookie (HttpOnly), fetch включает cookie автоматически.
            const reg = form.dataset.mode === 'register';
            const errorNode = document.getElementById('auth-error');
            if (reg && data.password !== data.confirm) {
                errorNode.textContent = 'Пароли не совпадают';
                return;
            }
            const submit = form.querySelector('button[type="submit"],button.primary');
            submit.disabled = true;
            errorNode.textContent = '';
            try {
                const user = reg
                    ? await apiRegister({username: String(data.username), email: String(data.email), password: String(data.password)})
                    : await apiLogin({email: String(data.email), password: String(data.password)});
                clearDraft();resetWork();setRemoteProfile(user);
                try { await loadSocial(); } catch(error) { toast(error.message); }
                renderAll();
                navigateTo('/');
                toast(reg ? 'Аккаунт создан' : 'Вход выполнен');
            } catch (error) {
                errorNode.textContent = error.message || 'Ошибка авторизации';
            } finally { submit.disabled = false; }
            break;
        }
        case 'profile': {
            try {
                const user = await apiUpdateProfile({
                    username: String(data.displayName).trim(), bio: String(data.bio || ''),
                    city: String(data.city || ''), other_site: String(data.other_site || ''),
                });
                setRemoteProfile(user);
                toast('Профиль обновлён на сервере');
                navigateTo('/users/' + encodeURIComponent(user.username));
                renderAll();
            } catch (error) { toast(error.message); }
            break;
        }
        case 'rename': {
            update(s => { const group = s.offlineCollections.find(g => String(g.id) === String(form.dataset.id)); if (group)
                group.title = String(data.title).trim(); });
            closeModal();
            refresh();
            toast('Подборка переименована');
            break;
        }

    }
}
function onKey(e) { if (e.key === 'Escape') {
    if (overlay.innerHTML) {
        closeModal();
        return;
    }
    if (menuOpen) { setMenu(false); return; }
    if (accountOpen || mobileSearch) {
        setAccount(false);
        mobileSearch = false;
        root.querySelector('.mobile-search-panel')?.classList.remove('open');
    }
} if (e.key === '/' && !['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) {
    e.preventDefault();
    const input = document.getElementById('search-input');
    input?.focus();
} }
function handleImageError(event) {
    const img = event.target;
    if (!(img instanceof HTMLImageElement)) return;
    const cover = img.closest('.post-cover');
    if (cover) {
        const card = cover.closest('.post-card');
        cover.remove();
        card?.classList.remove('with-cover');
        card?.classList.add('no-cover');
    } else if (img.closest('.article-image')) {
        img.closest('.article-image').remove();
    }
}
export function launch() { matchMedia('(max-width:800px)').addEventListener('change', event => { if (!event.matches) setMenu(false, false); }); document.addEventListener('error', handleImageError, true); document.addEventListener('click', onClick); document.addEventListener('input', onInput); document.addEventListener('change', onChange); document.addEventListener('submit', onSubmit); document.addEventListener('keydown', onKey); window.addEventListener('scroll', () => { document.getElementById('back-top')?.classList.toggle('visible', window.scrollY > 500); }); startRouter(pageChanged); }
