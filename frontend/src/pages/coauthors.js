import { request } from '../api/client.js';
import { session } from '../store.js';
import { esc } from '../shared/html.js';

export const listInvitations = () => request('/coauthors/me');
export const listMembers = id => request(`/coauthors/posts/${Number(id)}`);
export const inviteAuthor = (id, username) => request(`/coauthors/posts/${Number(id)}`, {method:'POST', body:{username}});
export const decideInvitation = (id, action) => request(`/coauthors/posts/${Number(id)}/decision`, {method:'PUT',body:{action}});
export const removeMember = (id, uid) => request(`/coauthors/posts/${Number(id)}/${Number(uid)}`, {method:'DELETE'});

export function renderInvitations(rows, error='') {
    if (!session().signedIn) return '<div class="empty">Войдите, чтобы просмотреть приглашения. <a href="/login" data-link>Войти</a></div>';
    return `<div class="page-head"><span class="eyebrow">СОВМЕСТНЫЕ ПУБЛИКАЦИИ</span><h1>Соавторство</h1><p>Приглашения и материалы, в которых вы участвуете.</p></div>${error ? `<p class="empty">${esc(error)}</p>` : rows === null ? '<p class="empty">Загрузка…</p>' : rows.map(r => `<div class="collab-row"><div>${r.post_status&&r.post_status!=='published'?r.status==='accepted'?`<a href="/editor/${Number(r.post_id)}" data-link><strong>${esc(r.title||'Без названия')}</strong></a>`:`<strong>${esc(r.title||'Без названия')}</strong>`:`<a href="/posts/${Number(r.post_id)}" data-link><strong>${esc(r.title)}</strong></a>`}<p class="muted">Основной автор: ${esc(r.owner)} · ${r.status === 'accepted' ? 'Вы соавтор' : 'Ожидает подтверждения'}</p></div><div class="collab-actions">${r.status === 'pending' ? `<button class="primary" data-act="collab-decision" data-id="${Number(r.post_id)}" data-value="accept">Принять</button>` : ''}<button class="outline" data-act="collab-decision" data-id="${Number(r.post_id)}" data-value="decline">${r.status === 'accepted' ? 'Отказаться от соавторства' : 'Отклонить'}</button></div></div>`).join('') || '<p class="empty">Приглашений пока нет.</p>'}`;
}

export function memberPanel(id, rows) {
    return `<p class="muted">После подтверждения пользователи появятся среди авторов и смогут редактировать текст.</p><div class="collab-list">${rows.map(r => `<div class="collab-row"><div><strong>${esc(r.username)}</strong><p class="muted">${r.status === 'accepted' ? 'Соавтор' : 'Ожидает подтверждения'}</p></div><button class="outline" data-act="collab-remove" data-id="${Number(id)}" data-value="${Number(r.user_id)}">${r.status === 'accepted' ? 'Удалить' : 'Отозвать'}</button></div>`).join('') || '<p class="muted">Соавторов пока нет.</p>'}</div><form data-form="collab-invite" data-id="${Number(id)}"><label>Имя пользователя<input name="username" minlength="3" maxlength="32" pattern="[a-zA-Z0-9_]+" required placeholder="username"></label><button class="primary">Пригласить</button></form>`;
}
