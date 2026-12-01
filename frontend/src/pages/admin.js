import { adminGet, adminWrite } from '../api/admin.js';
import { session } from '../store.js';
import { workStatuses } from '../api/work.js';
import { esc } from '../shared/html.js';

const tabs = {overview:'Обзор', topics:'Темы', tags:'Теги', users:'Пользователи', posts:'Публикации', audit:'Журнал действий'};
const paths = {topics:'taxonomy/topics', tags:'taxonomy/tags'};
const labels = {users:'Пользователи',posts:'Публикации',topics:'Темы',tags:'Теги',hidden_posts:'Скрытые публикации',audit:'События аудита'};
const actions = {create:'Создание',update:'Изменение',delete:'Удаление',merge:'Объединение',hide:'Скрытие',restore:'Восстановление',bootstrap:'Первый администратор',moderate:'Модерация',warn:'Предупреждение',auto_ban:'Автоматическая блокировка',revoke_warning:'Отмена предупреждения'};
let tab = 'overview', q = '', offset = 0, rows = null, error = '', busy = false, generation = 0;
export const isAdmin = () => session().user?.role === 'admin';
export function resetAdmin() { generation++; tab='overview'; q=''; offset=0; rows=null; error=''; busy=false; }
export async function loadAdmin(refresh) {
    if (!isAdmin()) return;
    const requestId = ++generation;
    rows = null; error = ''; refresh();
    try {
        const result = await adminGet(paths[tab] || tab, tab === 'overview' ? {} : {offset, ...(tab==='audit'?{}:{q})});
        if (requestId === generation) rows = result;
    } catch (e) { if (requestId === generation) error = e.message; }
    if (requestId === generation) refresh();
}
const button = (action, label, id='', value='') => `<button type="button" class="outline small" data-act="admin-${action}" data-id="${esc(id)}" data-value="${esc(value)}" ${busy?'disabled':''}>${esc(label)}</button>`;
const table = (headers, body) => `<div class="admin-scroll"><table class="admin-table"><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
const td = v => `<td>${esc(v)}</td>`;
function content() {
    if (error) return `<p class="notice" role="alert">${esc(error)}</p>${button('reload','Повторить')}`;
    if (!rows) return '<p class="muted" role="status">Загрузка…</p>';
    if (tab==='overview') return `<div class="admin-stats">${Object.entries(rows).map(([k,v])=>`<div class="aside-panel"><small>${esc(labels[k]||k)}</small><h2>${esc(v)}</h2></div>`).join('')}</div>`;
    let body = '';
    if (tab==='topics'||tab==='tags') body=table(['ID','Название','Slug','Публикаций','Статус','Действия'],rows.map(r=>`<tr>${td(r.id)}${td(r.name)}${td(r.slug)}${td(r.posts_count)}${td(r.enabled?'Активен':'Отключён')}<td class="admin-actions">${button('rename','Изменить',r.id)}${button('toggle',r.enabled?'Отключить':'Включить',r.id,!r.enabled)}${tab==='tags'?button('merge','Объединить',r.id):''}${r.posts_count===0?button('delete','Удалить',r.id):''}</td></tr>`).join(''));
    if (tab==='users') body=table(['Пользователь','Роль','Статус','Предупреждения','Действия'],rows.map(r=>`<tr>${td(r.username)}${td(r.role)}${td(r.is_active?'Активен':'Заблокирован')}${td((r.warnings_count||0)+'/5')}<td class="admin-actions">${r.id===session().user.id?'Ваш аккаунт':button('role',r.role==='admin'?'Сделать пользователем':'Сделать админом',r.id,r.role==='admin'?'user':'admin')+button('active',r.is_active?'Заблокировать':'Разблокировать',r.id,!r.is_active)+button('warnings','История',r.id)}</td></tr>`).join(''));
    if (tab==='posts') body=table(['ID','Название','Автор','Просмотры','Статус','Действия'],rows.map(r=>`<tr>${td(r.id)}<td>${r.is_hidden?esc(r.title):`<a href="/posts/${esc(r.id)}" data-link>${esc(r.title)} ↗</a>`}</td>${td(r.author)}${td(r.views_count)}${td(workStatuses[r.status]||(r.is_hidden?'Скрыта':'Опубликована'))}<td>${button('inspect','Читать',r.id)}${['published','review','blocked'].includes(r.status)?button('moderate','На доработку',r.id,'revision'):''}${['published','review','revision'].includes(r.status)?button('moderate','Заблокировать',r.id,'blocked'):''}${['review','blocked'].includes(r.status)?button('moderate','Одобрить',r.id,'approve'):''}</td></tr>`).join(''));
    if (tab==='audit') body=table(['Дата','Кто','Действие','Объект','Детали'],rows.map(r=>`<tr>${td(new Date(r.created_at).toLocaleString('ru-RU'))}${td(r.actor)}${td(actions[r.action]||r.action)}${td(`${labels[r.target_type]||r.target_type} #${r.target_id}`)}<td><details><summary>Подробнее</summary><pre>${esc(JSON.stringify(r.details,null,2))}</pre></details></td></tr>`).join(''));
    return `${rows.length?body:'<p class="empty">Записей пока нет.</p>'}<div class="admin-actions">${offset?button('prev','← Назад'):''}<small>Страница ${offset/50+1}</small>${rows.length===50?button('next','Далее →'):''}</div>`;
}
export function renderAdmin() {
    if (!isAdmin()) return '<div class="empty"><h1>Доступ ограничен</h1><p>Требуется аккаунт администратора.</p><a href="/" data-link>На главную</a></div>';
    return `<section class="admin-page"><div class="page-head"><div><span class="eyebrow">ПОСТИК / АДМИНИСТРИРОВАНИЕ</span><h1>Управление платформой</h1><p>Справочники, аккаунты, публикации и история изменений.</p></div></div><div class="tabs admin-tabs">${Object.entries(tabs).map(([k,v])=>`<button data-act="admin-tab" data-value="${k}" class="${tab===k?'active':''}">${v}</button>`).join('')}</div><div class="admin-toolbar"><h2>${tabs[tab]}</h2>${!['overview','audit'].includes(tab)?`<form data-form="admin-search"><input name="q" maxlength="100" placeholder="Поиск" value="${esc(q)}"><button class="outline">Найти</button></form>`:''}${['topics','tags'].includes(tab)?`<form data-form="admin-create"><input name="name" required maxlength="80" placeholder="Название"><button class="primary" ${busy?'disabled':''}>Добавить</button></form>`:''}</div>${content()}</section>`;
}
export async function adminAction(el, refresh, toast, rehydrate) {
    if (!isAdmin() || busy) return;
    const action = el.dataset.act.slice(6), value=el.dataset.value, id=el.dataset.id;
    if (action==='tab') { if (!(value in tabs)) return; tab=value; offset=0; q=''; return loadAdmin(refresh); }
    if (action==='reload') return loadAdmin(refresh);
    if (action==='prev'||action==='next') { offset=Math.max(0,offset+(action==='next'?50:-50)); return loadAdmin(refresh); }
    const row=Array.isArray(rows)?rows.find(r=>String(r.id)===id):null;
    if (!row) return;
    if(action==='inspect') { try { const post=await adminGet(`posts/${id}`); window.alert(`${post.title}\nАвтор: ${post.author}\n\n${post.summary||''}\n\n${post.content_md}`); } catch(e) { toast(e.message); } return; }
    let path=`${paths[tab]||tab}/${id}`, method='PATCH', body;
    if(action==='warnings'){
        try{
            const records=await adminGet(`users/${id}/warnings`);
            const active=records.filter(w=>!w.revoked_at);
            const detail=records.map(w=>`${w.id}: ${w.reason} (материал #${w.post_id}) ${w.revoked_at?'[отменено]':''}`).join('\n');
            if(!active.length){window.alert(detail||'Предупреждений нет');return;}
            const chosen=window.prompt(`Предупреждения @${row.username}:\n${detail}\n\nID предупреждения для отмены (или отмените окно):`);
            if(!active.some(w=>String(w.id)===chosen)) return;
            const reason=window.prompt('Причина отмены (до 80 символов)');if(!reason?.trim()) return;
            return mutate(`warnings/${Number(chosen)}/revoke`,'POST',{name:reason},refresh,toast,rehydrate);
        }catch(e){toast(e.message);return;}
    }
    if(action==='moderate'){
        const reason=window.prompt('Причина решения модерации');if(!reason?.trim()) return;
        let warn_user_ids=[];
        if(value==='blocked'){
            try{
                const post=await adminGet(`posts/${id}`);
                const members=post.participants.filter(p=>p.id!==session().user.id);
                const raw=window.prompt(`Кому вынести предупреждение? ID через запятую. Пустое поле — блокировка без предупреждений.\n${members.map(p=>`${p.id}: @${p.username}`).join('\n')}`, '');
                if(raw===null) return;
                warn_user_ids=raw.trim()?raw.split(',').map(s=>Number(s.trim())):[];
                if(warn_user_ids.some(uid=>!members.some(p=>p.id===uid))){toast('Выберите ID из списка');return;}
            }catch(e){toast(e.message);return;}
        }
        return mutate(`posts/${id}/moderate`,'POST',{action:value,reason,warn_user_ids},refresh,toast,rehydrate);
    }
    if (action==='rename') { const name=window.prompt('Новое название',row.name); if (!name?.trim()) return; body={name}; }
    else if (action==='toggle') body={enabled:value==='true'};
    else if (action==='delete') { if (!window.confirm(`Удалить «${row.name}»?`)) return; method='DELETE'; }
    else if (action==='merge') {
        const targets=rows.filter(r=>r.id!==row.id&&r.enabled).map(r=>`${r.id}: ${r.name}`).join('\n');
        const target=window.prompt(`ID целевого тега (можно взять из списка ниже или другой страницы):\n${targets}`);
        if (!target || !/^\d+$/.test(target)) return;
        if (!window.confirm(`Перенести публикации тега «${row.name}» и заблокировать исходный тег?`)) return;
        path=`tags/${id}/merge`; method='POST'; body={target_id:Number(target)};
    } else if (action==='active'||action==='role') {
        if (!window.confirm(`Изменить права или статус @${row.username}?`)) return;
        body=action==='active'?{is_active:value==='true'}:{role:value};
    } else if (action==='hide') { const reason=window.prompt('Причина изменения видимости публикации'); if (!reason?.trim()) return; body={is_hidden:value==='true',reason}; }
    else return;
    await mutate(path,method,body,refresh,toast,rehydrate);
}
async function mutate(path,method,body,refresh,toast,rehydrate) {
    if (busy) return;
    busy=true; refresh();
    try { await adminWrite(path,method,body); await rehydrate(); toast('Изменение сохранено'); }
    catch(e) { toast(e.message); }
    finally { busy=false; await loadAdmin(refresh); }
}
export async function adminSubmit(form, data, refresh, toast, rehydrate) {
    if (!isAdmin()||busy) return;
    if (form==='admin-search') { q=String(data.q||''); offset=0; return loadAdmin(refresh); }
    if (form==='admin-create'&&['topics','tags'].includes(tab)) await mutate(paths[tab],'POST',{name:String(data.name)},refresh,toast,rehydrate);
}
