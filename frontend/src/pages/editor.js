import { createWork, saveWork, publishWork, getWork, workStatuses } from '../api/work.js';
import { state, session, authorName, posts, topics, postById, addDraft, deleteDraft, update, topicId, rememberPost, tags } from '../store.js';
import { esc, icon, safeImage } from '../shared/html.js';
import { replaceEditorPath } from '../router.js';
import { markdownToHtml } from '../shared/markdown.js';
let current = null, timer = null, pending = null;
const accountId = () => session().user?.id ?? null;
const ownLocal = record => record.data?.ownerId == null || record.data.ownerId === accountId();
function statusText(d,text) { d.syncMessage=text; if(current===d&&typeof document!=='undefined') { const el=document.getElementById('draft-sync'); if(el) el.textContent=text; } }
const editable = d => !d.status || ['draft','revision'].includes(d.status);
const snapshot = d => ({title:d.title,summary:d.excerpt||null,content_md:d.content,format:d.kind,cover_url:d.coverImage||null,topic_ids:(d.topics||[]).map(topicId),tag_names:d.tags||[],parent_id:d.parentId||null,coauthor_names:[]});

const blank = () => ({ id: 'draft-' + (globalThis.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2)), ownerId:accountId(), status:'draft', isOwner:true, kind: 'article', title: '', excerpt: '', content: '', tags: [], coauthorNames: '', topics: topics().slice(0, 1), parentId: null, coverImage: null });
export function newDraft(parentId = null) { clearTimeout(timer); current = blank(); if (parentId) {
    const p = postById(parentId);
    if (p) {
        current.parentId = p.id;
        current.title = 'Продолжение: ' + p.title;
        current.topics = (p.topics || [p.topic]).filter(t => topics().includes(t)).slice(0, 3);
        current.content = `> Продолжение материала «${p.title}», автор: ${p.author}.\n\n## Мой взгляд\n`;
    }
} return current; }
export function openDraft(id) { const rec = state().localDrafts.find(d => String(d.id) === String(id) && ownLocal(d)); current = rec ? sanitize({ ...blank(), ...rec.data, id: rec.id, ownerId:accountId(), dirty:true }) : blank(); return current; }
export function draft() { return current && current.ownerId === accountId() ? current : newDraft(); }
export function clearDraft() { clearTimeout(timer); current = null; }
function sanitize(d) { return { ...d, topics: [...new Set((d.topics || []).filter(t => typeof t === "string" && t.trim()))], tags: Array.isArray(d.tags) ? d.tags : String(d.tags || '').split(',').map(s => s.trim()).filter(Boolean) }; }
export function saveCurrentDraft() {
    if (!current || current.ownerId !== accountId() || !editable(current)) return true;
    if(current.dirty || (!current.serverId && [current.title,current.content,current.excerpt,current.coverImage].some(Boolean)) || current.coauthorNames) return addDraft(sanitize(current));
    return true;
}
function changed() {
    if(!current || !editable(current)) return;
    current.dirty=true;
    const localSaved=saveCurrentDraft();
    if(!accountId()){statusText(current,localSaved?'Локальная копия':'Не удалось сохранить на устройстве');return;}
    clearTimeout(timer);
    const d=current;
    statusText(d,localSaved?'Локальная копия · ожидает синхронизации':'Не удалось сохранить локально · ожидает сервер');
    timer=setTimeout(()=>{if(current===d) syncDraft().catch(()=>{});},1500);
}
export async function openServerDraft(id, stillCurrent = () => true) {
    const uid=accountId(), result=await getWork(id);
    if(accountId()!==uid || !stillCurrent()) throw new Error('Редактор изменился');
    if(result.status==='published') throw new Error('Материал уже опубликован');
    clearTimeout(timer);
    current={...blank(),serverId:result.id,revision:result.edit_revision,ownerId:uid,status:result.status,isOwner:result.is_owner,moderationReason:result.moderation_reason,title:result.title,excerpt:result.summary||'',content:result.content_md,kind:result.format,topics:result.topic_names||[],tags:result.tag_names||[],parentId:result.parent_id,coverImage:result.cover_url,syncMessage:'Сохранено на сервере',dirty:false};
    // Never overwrite an unsynced local conflict copy when opening a fresh remote revision.
    return current;
}
export async function syncDraft({force=false,invite=false}={}) {
    const d=current;
    if(!d||!accountId()||d.ownerId!==accountId()) throw new Error('Войдите в аккаунт');
    if(!editable(d)) throw new Error('Материал недоступен для редактирования');
    clearTimeout(timer);
    if(pending){await pending; if(current!==d) throw new Error('Черновик изменился');}
    if(d.serverId&&!d.dirty&&!force&&!invite) return d;
    const uid=accountId();
    const payload=snapshot(sanitize(d));
    if(d.isOwner&&payload.topic_ids.some(id=>!id)) throw new Error('Одна из тем отсутствует на сервере');
    // Legacy data URLs stay local until the user uploads them to a private draft.
    if((d.isOwner&&payload.cover_url?.startsWith('data:')) || /data:image\//i.test(payload.content_md)) {statusText(d,'Локально: замените старые встроенные изображения');throw new Error('Замените старые локальные изображения перед синхронизацией');}
    const namesBefore=d.coauthorNames;
    if(invite&&d.isOwner) payload.coauthor_names=String(namesBefore||'').split(',').map(s=>s.trim().replace(/^@/,'')).filter(Boolean);
    const before=JSON.stringify(snapshot(d));
    statusText(d,'Сохранение…');
    const task=(async()=>{
      try {
        const result=d.serverId?await saveWork(d.serverId,d.isOwner?{...payload,edit_revision:d.revision}:{content_md:payload.content_md,edit_revision:d.revision}):await createWork({...payload,client_draft_id:d.id});
        if(accountId()!==uid) throw new Error('Аккаунт изменился');
        d.serverId=result.id; d.revision=result.edit_revision; d.status=result.status; d.isOwner=result.is_owner;
        if(current===d){replaceEditorPath(d.serverId); if(typeof document!=='undefined'){const btn=document.getElementById('work-members');if(btn){btn.hidden=false;btn.dataset.id=String(d.serverId);}}}
        if(invite&&d.coauthorNames===namesBefore) d.coauthorNames='';
        d.dirty=JSON.stringify(snapshot(d))!==before;
        if(d.dirty || d.coauthorNames) {const saved=addDraft(sanitize(d));statusText(d,saved?'Локальная копия · ожидает синхронизации':'Новые изменения пока только в редакторе');}
        else {deleteDraft(d.id);statusText(d,'Сохранено на сервере');}
        return d;
      } catch(e){ if(accountId()===uid){d.dirty=true;const saved=addDraft(sanitize(d));statusText(d,saved?(e.status===409?'Конфликт версий · локальная копия сохранена':'Не синхронизировано · локальная копия'):'Не сохранено · скопируйте текст перед закрытием');} throw e; }
    })();
    pending=task;
    try {return await task;} finally {if(pending===task) pending=null;}
}

export function updateCurrentDraft(key, value) { draft()[key] = value; if(key==='coauthorNames') saveCurrentDraft(); else changed(); }
export function preview() { const d = draft(), parent = postById(d.parentId); return `<article class="preview-paper prose"><span class="eyebrow">ПРЕДПРОСМОТР / ${d.kind === 'post' ? 'Пост' : d.kind === 'blog' ? 'Блог' : 'Статья'}</span><h1>${esc(d.title || 'Здесь будет заголовок')}</h1><p class="article-lead">${esc(d.excerpt || 'Краткое описание появится здесь.')}</p><div class="tags">${(d.topics || []).map(t => `<span>${esc(t)}</span>`).join('')}${(d.tags || []).map(t => `<span>#${esc(t)}</span>`).join('')}</div>${parent ? `<blockquote>Продолжение материала «${esc(parent.title)}», автор: ${esc(parent.author)}.</blockquote>` : ''}${d.coverImage ? `<img class="preview-cover" src="${safeImage(d.coverImage)}" alt="Обложка">` : ''}${markdownToHtml(d.content || '## С чего начнём?')}</article>`; }
export function renderEditor() { const d = draft(); const ownPosts = posts().filter(p => Number(p.author_id) === Number(session().user?.id) && String(p.id) !== String(d.id)); return `<div class="editor-page"><div class="editor-top"><div><span class="eyebrow">ВАША ИСТОРИЯ</span><h1>Редактор</h1><small id="draft-sync">${esc(d.syncMessage||'Локальная копия · автосохранение на сервер')}</small><p class="muted">${esc(workStatuses[d.status]||'Черновик')}${d.moderationReason?' · '+esc(d.moderationReason):''}</p></div><div class="editor-top-actions"><button class="outline" data-act="new-draft">Новый черновик</button><a href="/my-posts" data-link class="icon-button" aria-label="Закрыть редактор">${icon('close')}</a></div></div><div class="editor-actionbar"><div class="tabs editor-tabs"><button data-act="editor-tab" data-tab="edit" class="active">Редактор</button><button data-act="editor-tab" data-tab="preview">Предпросмотр</button></div>${editable(d)?`<div class="work-actions"><button class="outline" data-act="save-work">Сохранить</button>${d.isOwner?`<button class="primary" data-act="publish">${d.status==='revision'?'На рассмотрение':'Опубликовать ↗'}</button>`:''}</div>`:''}</div><div class="editor-columns"><div class="editor-form">${!editable(d)?'<p class="notice">Материал доступен только для чтения.</p>':''}<fieldset class="work-editor-fields" ${!editable(d)?'disabled':''}><div class="field-set"><label for="post-kind">Формат публикации</label><select id="post-kind" data-editor="kind"><option value="article" ${d.kind === 'article' ? 'selected' : ''}>Статья — подробный материал</option><option value="post" ${d.kind === 'post' ? 'selected' : ''}>Пост — короткая мысль</option><option value="blog" ${d.kind === 'blog' ? 'selected' : ''}>Блог — личная история</option></select><p class="field-help">Статья подходит для подробного текста, пост — для короткой мысли, блог — для личной истории.</p></div><div class="field-set"><label for="post-parent">Продолжение публикации (необязательно)</label><select id="post-parent" data-editor="parentId"><option value="">Самостоятельная публикация</option>${ownPosts.map(p => `<option value="${p.id}" ${String(d.parentId) === String(p.id) ? 'selected' : ''}>${esc(p.title)}</option>`).join('')}</select>${d.parentId ? `<button class="text-btn" data-act="unlink-parent">Отменить продолжение</button>` : ''}</div><div class="field-set" ${d.isOwner?'':'hidden'}><label for="coauthor-names">Соавторы (необязательно)</label><input id="coauthor-names" data-editor="coauthorNames" value="${esc(d.coauthorNames || '')}" maxlength="180" placeholder="username, another_author"><small>До пяти имён через запятую. Приглашения отправляются кнопкой ниже, до публикации.</small><button class="outline" data-act="invite-work">Сохранить и пригласить</button><button id="work-members" class="text-btn" data-act="collab-manage" data-id="${Number(d.serverId||0)}" ${d.serverId?'':'hidden'}>Управление соавторами</button></div><div class="field-set"><label class="cover-upload">${icon('file')} ${d.coverImage ? 'Заменить обложку' : 'Добавить обложку'}<input id="cover-upload" type="file" accept="image/jpeg,image/png,image/webp" hidden></label>${d.coverImage ? `<img class="cover-thumb" src="${safeImage(d.coverImage)}" alt="Текущая обложка"><button class="text-btn" data-act="remove-cover">Удалить обложку</button>` : ''}<small>JPEG, PNG, WebP / до 5 МБ</small></div><label class="sr-only" for="post-title">Заголовок</label><textarea id="post-title" class="title-input autoheight" data-editor="title" rows="2" maxlength="200" placeholder="Начните с заголовка">${esc(d.title)}</textarea><div class="field-set"><label>Темы публикации (от 1 до 3)</label><div id="selected-topics" class="selected-topics">${(d.topics || []).map(t => `<button class="topic-chip" data-act="remove-topic" data-name="${esc(t)}">${esc(t)} ×</button>`).join('')}</div><select id="add-topic"><option value="">+ Добавить тему</option>${topics().filter(t => !(d.topics || []).includes(t)).map(t => `<option>${esc(t)}</option>`).join('')}</select></div><div class="field-set"><label for="post-summary">Коротко о главном</label><textarea id="post-summary" class="autoheight" rows="2" maxlength="500" data-editor="excerpt" placeholder="Заинтересуйте читателя в двух предложениях">${esc(d.excerpt)}</textarea></div><div class="field-set"><label for="post-tags">Теги (через запятую)</label><input id="post-tags" data-editor="tags" value="${esc((d.tags || []).join(', '))}" placeholder="Linux, личный опыт, сервер"><select id="add-tag" aria-label="Выбрать существующий тег"><option value="">+ Выбрать существующий тег</option>${tags().map(t=>`<option value="${esc(t)}">${esc(t)}</option>`).join('')}</select></div><div class="format-toolbar"><button data-insert="**|**" title="Жирный"><b>B</b></button><button data-insert="*|*" title="Курсив"><i>I</i></button><button data-insert="## |" title="Заголовок">H2</button><button data-insert="### |" title="Подзаголовок">H3</button><button data-insert="- |" title="Список">≡</button><button data-insert="> |" title="Цитата">❞</button><label class="import-file" title="Вставить изображение">${icon('plus')} Изображение<input id="inline-image-import" type="file" accept="image/jpeg,image/png,image/webp" hidden></label><label class="import-file">${icon('up')} .md<input id="markdown-import" type="file" accept=".md,.markdown,text/markdown,text/plain" hidden></label></div><label class="sr-only" for="post-content">Текст статьи</label><textarea id="post-content" data-editor="content" class="content-input autoheight" rows="15" placeholder="Расскажите, что вас увлекает…">${esc(d.content)}</textarea><div class="editor-hint"><span id="word-count">${String(d.content || '').trim().split(/\s+/).filter(Boolean).length} слов</span><span>Поддерживается Markdown</span></div></fieldset></div><div class="preview-area" id="preview-area">${preview()}</div></div></div>`; }
export function initializeEditor() { document.querySelectorAll('.autoheight').forEach(el => resize(el)); if(!draft().isOwner) document.querySelectorAll('.editor-form input,.editor-form select,.editor-form textarea:not(#post-content),.editor-form [data-act=remove-topic],.editor-form [data-act=remove-cover],.editor-form [data-act=unlink-parent]').forEach(el=>{el.disabled=true;}); }
export function resize(el) { if (!(el instanceof HTMLTextAreaElement))
    return; el.style.height = 'auto'; el.style.height = Math.max(el.id === 'post-content' ? 240 : 40, el.scrollHeight) + 'px'; }
export function handleEditorInput(el) { const key = el.dataset.editor; if (!key)
    return false; const value = key === 'parentId' ? (el.value ? Number(el.value) : null) : key === 'tags' ? el.value.split(',').map(s => s.trim()).filter(Boolean) : el.value; updateCurrentDraft(key, value); if (key === 'content') {
    const counter = document.getElementById('word-count');
    if (counter)
        counter.textContent = String(value || '').trim().split(/\s+/).filter(Boolean).length + ' слов';
} if (el.matches('textarea'))
    resize(el); const pane = document.getElementById('preview-area'); if (pane)
    pane.innerHTML = preview(); return true; }
export function changeTopic(name, remove = false) { if (!name && !remove)
    return; const selected = (draft().topics || []).filter(t => typeof t === "string" && t.trim()); draft().topics = remove ? selected.filter(t => t !== name) : [...new Set([...selected, name])].slice(0, 3); changed(); const chips = document.getElementById('selected-topics'); if (chips)
    chips.innerHTML = draft().topics.map(t => `<button class="topic-chip" data-act="remove-topic" data-name="${esc(t)}">${esc(t)} ×</button>`).join(''); const select = document.getElementById('add-topic'); if (select)
    select.innerHTML = `<option value="">+ Добавить тему</option>${topics().filter(t => !draft().topics.includes(t)).map(t => `<option>${esc(t)}</option>`).join('')}`; const pane = document.getElementById('preview-area'); if (pane)
    pane.innerHTML = preview(); }
export async function publishDraft() {
    const d=draft();
    if (!session().signedIn) return {error:'Для публикации нужно войти в аккаунт.'};
    if (!d.isOwner || !editable(d)) return {error:'Публикует только основной автор доступного материала.'};
    if(d.title.trim().length<3||!d.content.trim()||!d.topics.length) return {error:'Добавь заголовок, тему и текст статьи.'};
    try {
        await syncDraft({force:true,invite:true});
        if(current!==d||d.dirty) return {error:'Текст изменился во время сохранения. Повторите публикацию.'};
        const result=await publishWork(d.serverId,d.revision);
        if(current!==d||accountId()!==d.ownerId) return {error:'Материал обновлён на сервере.'};
        deleteDraft(d.id); clearDraft();
        return result.status==='review'?{review:true}:{post:rememberPost(result.post)};
    } catch(e){return {error:e.message||'Не удалось опубликовать'};}
}
export function draftList() { const drafts = [...state().localDrafts].filter(ownLocal).sort((a, b) => b.updated - a.updated); return `<section class="drafts"><div class="section-head"><div><span class="eyebrow">ЛОКАЛЬНЫЕ КОПИИ</span><h2>Локальные черновики <small>${drafts.length}</small></h2></div><button class="outline" data-act="new-draft">+ Новый черновик</button></div>${drafts.map(d => `<div class="draft-row"><button data-act="open-draft" data-id="${esc(d.id)}"><strong>${esc(d.data.title || 'Без названия')}</strong><small>${esc((d.data.excerpt || d.data.content || 'Пустой черновик').slice(0, 130))}</small></button><button data-act="delete-draft" data-id="${esc(d.id)}" aria-label="Удалить черновик">×</button></div>`).join('') || '<p class="muted">Черновиков пока нет.</p>'}<p class="notice">Здесь хранятся несинхронизированные и старые локальные копии. Открытие серверной версии не удаляет их.</p><h2>Опубликованные</h2></section>`; }
