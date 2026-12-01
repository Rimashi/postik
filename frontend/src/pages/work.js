import { listWork, listWarnings, workStatuses } from '../api/work.js';
import { session } from '../store.js';
import { esc } from '../shared/html.js';
let rows=[], warnings=[], uid=null, error='', loading=false, generation=0;
export function resetWork(){ generation++; rows=[];warnings=[];uid=null;error='';loading=false; }
export async function loadWork(){
    const user=session().user?.id, epoch=++generation;
    uid=user; rows=[];warnings=[]; error='';loading=true;
    if(!user){loading=false;return;}
    try {const [result,history]=await Promise.all([listWork(),listWarnings()]);if(epoch===generation&&user===session().user?.id){rows=result;warnings=history;}}
    catch(e){if(epoch===generation) error=e.message;}
    finally {if(epoch===generation) loading=false;}
}
export function workList(){
    if(uid!==session().user?.id || !uid || loading) return '<p class="muted">Загрузка серверных материалов…</p>';
    if(error) return `<p class="notice">${esc(error)} <button class="outline" data-act="reload-work">Повторить</button></p>`;
    const group=(title,items)=>`<section class="work-group"><h3>${title} <small>${items.length}</small></h3>${items.map(p=>`<div class="draft-row work-row"><a href="/editor/${Number(p.id)}" data-link><strong>${esc(p.title||'Без названия')}</strong><small>${esc(workStatuses[p.status]||p.status)} · ${p.is_owner?'Основной автор':'Соавтор'}${p.moderation_reason?' · '+esc(p.moderation_reason):''}</small></a>${p.is_owner&&p.status==='draft'?`<button data-act="delete-work" data-id="${Number(p.id)}" data-value="${Number(p.edit_revision)}" aria-label="Удалить серверный черновик">×</button>`:''}</div>`).join('')||'<p class="muted">Пока нет материалов.</p>'}</section>`;
    return `<section class="drafts">${warnings.length?`<div class="notice"><strong>Предупреждения: ${warnings.filter(w=>!w.revoked_at).length}/5</strong><details><summary>История предупреждений</summary>${warnings.map(w=>`<p>${esc(w.reason)} · материал #${Number(w.post_id)}${w.revoked_at?' · отменено':''}</p>`).join('')}</details></div>`:''}<div class="section-head"><div><span class="eyebrow">СОХРАНЕНЫ НА СЕРВЕРЕ</span><h2>Рабочие материалы</h2></div><button class="outline" data-act="new-draft">+ Новый черновик</button></div>${group('Черновики',rows.filter(p=>p.status==='draft'&&p.is_owner))}${group('Совместные черновики',rows.filter(p=>p.status==='draft'&&!p.is_owner))}${group('Требуют внимания',rows.filter(p=>p.status!=='draft'))}</section>`;
}
