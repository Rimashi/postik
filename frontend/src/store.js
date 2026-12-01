import { listPosts } from './api/posts.js';
import { listTopics, listTags } from './api/taxonomy.js';
import { getSession } from './api/auth.js';
import { request } from './api/client.js';
import { getProfile } from './api/users.js';
import { listComments, createComment } from './api/comments.js';
const KEY = 'postik-demo-v1';
// JWT живёт только в HttpOnly-cookie: браузерная сессия не хранится в localStorage.
const defaults = () => ({ customPosts: [], customComments: [], saved: [], votes: {}, commentVotes: {}, following: [], interests: [], localDrafts: [], offlineCollections: [], myProfile: { displayName: '', bio: '' }, theme: 'dark', blockedTags: [] });
const parse = (key) => { try {
    return JSON.parse(localStorage.getItem(key) || 'null');
}
catch {
    return null;
} };
let data = { ...defaults(), ...(parse(KEY) || {}) };
for (const key of ['customPosts', 'customComments', 'saved', 'following', 'interests', 'localDrafts', 'offlineCollections', 'blockedTags'])
    if (!Array.isArray(data[key]))
        data[key] = defaults()[key];
for (const key of ['votes', 'commentVotes'])
    if (typeof data[key] !== 'object' || !data[key])
        data[key] = {};
if (!data.myProfile || typeof data.myProfile !== 'object')
    data.myProfile = defaults().myProfile;
let auth = { signedIn: false, name: '', user: null };
const emptySocial = () => ({ following:[], saved:[], interests:[], votes:{}, comment_votes:{} });
let social = emptySocial(), socialReady = false, socialEpoch = 0;
const collections = {following:[],bookmarks:[],mine:[]};
const collectionErrors = {};
export const collectionError = name => collectionErrors[name] || '';
export const collectionPosts = name => collections[name] || [];
export const follows = id => social.following.includes(Number(id));
export const followableAuthorIds = p => [...new Set([
    ...(p.authorIsActive !== false ? [p.author_id] : []),
    ...(p.coauthors || []).filter(c => c.is_active !== false).map(c => c.id),
].map(Number).filter(id => Number.isSafeInteger(id) && id > 0 && id !== Number(auth.user?.id)))];
export async function followArticleAuthors(postId) {
    if (!auth.user) throw new Error('Войдите в аккаунт');
    if (socialPending) throw new Error('Подождите завершения запроса');
    socialPending=true;
    try {
        if (!socialReady) await loadSocial();
        const epoch=socialEpoch, uid=auth.user?.id;
        if (!uid || !socialReady) throw new Error('Не удалось загрузить настройки аккаунта');
        const result=await request(`/social/posts/${Number(postId)}/follows`,{method:'PUT'});
        if (epoch!==socialEpoch || auth.user?.id!==uid) return;
        social.following=result.following;
        return result;
    } finally { socialPending=false; }
}
export const bookmarked = id => social.saved.includes(Number(id));
export const interested = id => social.interests.includes(Number(id));
export const myVote = (id, comment=false) => Number((comment ? social.comment_votes : social.votes)[id] || 0);
export async function loadSocial() {
    const epoch = ++socialEpoch;
    socialReady = false;
    if (!auth.user) { social=emptySocial(); return; }
    const result = await request('/social/me');
    if (epoch !== socialEpoch) return;
    social = result;
    socialReady = true;
}
export async function loadCollection(name) {
    const uid = auth.user?.id, epoch=socialEpoch;
    collectionErrors[name] = '';
    if (!uid) { collections[name]=[]; return; }
    try {
        const rows = await listPosts({collection:name,limit:100});
        if (epoch===socialEpoch && auth.user?.id===uid) collections[name]=rows.map(mapServerPost);
    } catch (error) {
        if (epoch===socialEpoch) { collections[name]=[]; collectionErrors[name]=error.message; }
        throw error;
    }
}
let socialPending = false;
export async function changeSocial(kind, id, desired) {
    if (!auth.user) throw new Error('Войдите в аккаунт');
    if (socialPending) throw new Error('Подождите завершения запроса');
    socialPending = true;
    try {
        if (!socialReady) await loadSocial();
        const epoch=socialEpoch, uid=auth.user?.id;
        if (!uid || !socialReady) throw new Error('Не удалось загрузить настройки аккаунта');
        id=Number(id);
        const isVote=kind==='posts' || kind==='comments';
        const field=({follows:'following',bookmarks:'saved',interests:'interests',posts:'votes',comments:'comment_votes'})[kind];
        const value=isVote ? (myVote(id,kind==='comments')===desired ? 0 : desired) : (desired ?? !social[field].includes(id));
        const result=await request(`/social/${kind}/${id}${isVote?'/vote':''}`,{method:'PUT',body:isVote?{value}:{enabled:value}});
        if (epoch!==socialEpoch || auth.user?.id!==uid) return;
        if (isVote) {
            social[field][id]=result.value;
            const rows=kind==='posts' ? allCachedPosts() : [...remoteComments.values()].flat();
            for (const row of rows) if (Number(row.id)===id) row.score=result.score;
        } else {
            social[field]=social[field].filter(x=>x!==id);
            if(result.enabled) social[field].push(id);
        }
        return result;
    } finally { socialPending=false; }
}

let remotePosts = [];
let remoteTopics = [];
let serverError = '';
let remoteAuthors = [];
let remoteTags = [];
let popular = [];
export const tags = () => remoteTags.map(t=>t.name);
export const popularPosts = () => popular;
const profiles = new Map();
export const topAuthors = () => remoteAuthors;
export const profileData = name => profiles.get(name);
export async function loadProfile(name) {
    if (name==='me') name=authorName();
    profiles.set(name, {loading:true});
    try { const [user, items] = await Promise.all([getProfile(name), listPosts({author:name, limit:100})]); profiles.set(name,{user, posts:items.map(mapServerPost)}); }
    catch(e) { profiles.set(name,{error:e.message}); }
}
export function forgetPost(id) { remotePosts=remotePosts.filter(p=>String(p.id)!==String(id)); popular=popular.filter(p=>String(p.id)!==String(id)); for (const key of Object.keys(collections)) collections[key]=collections[key].filter(p=>String(p.id)!==String(id)); }
export const state = () => data;
export const session = () => auth;
export const save = () => { try {
    localStorage.setItem(KEY, JSON.stringify(data));
    return true;
}
catch {
    return false;
} };
export const update = (fn) => { fn(data); return save(); };
export const updateSession = (value) => {
    const next={...auth,...value};
    if (next.user?.id !== auth.user?.id) {
        socialEpoch++; social=emptySocial(); socialReady=false;
        collections.following=[]; collections.bookmarks=[]; collections.mine=[];
        delete collectionErrors.following; delete collectionErrors.bookmarks; delete collectionErrors.mine;
    }
    auth=next;
};
export const posts = () => [...remotePosts];
export const postById = (id) => posts().find(p => String(p.id) === String(id));
// Legacy local comments are deliberately not imported or attributed to a server user.
const remoteComments = new Map();
const commentStatuses = new Map();
export const comments = postId => remoteComments.get(String(postId)) || [];
export const commentsStatus = postId => commentStatuses.get(String(postId)) || 'loading';
export const commentCount = postId => commentsStatus(postId) === 'ready'
    ? comments(postId).length : Number(postById(postId)?.commentsCount || 0);
const mapComment = c => ({ id:c.id, post:c.post_id, parent:c.parent_id, author:c.author_username,
    text:c.text, age:new Date(c.created_at).toLocaleString('ru-RU'), score:Number(c.score || 0) });
function allCachedPosts() { return [...remotePosts, ...popular, ...collections.following, ...collections.bookmarks, ...collections.mine, ...Array.from(profiles.values()).flatMap(x=>x.posts || [])]; }
function updateCommentCount(postId, count) {
    for (const p of allCachedPosts())
        if (String(p.id) === String(postId)) p.commentsCount = count;
}
export async function loadComments(postId) {
    const key = String(postId);
    commentStatuses.set(key, 'loading');
    try {
        const rows = (await listComments(postId)).map(mapComment);
        remoteComments.set(key, rows);
        updateCommentCount(postId, rows.length);
        commentStatuses.set(key, 'ready');
    } catch (error) {
        commentStatuses.set(key, 'error');
        throw error;
    }
}
export async function submitComment(postId, text, parentId = null) {
    const key = String(postId);
    const saved = mapComment(await createComment(postId, {text, parent_id:parentId}));
    const rows = comments(postId).filter(c => c.id !== saved.id);
    remoteComments.set(key, [...rows, saved]);
    if (commentsStatus(postId) === 'ready') updateCommentCount(postId, rows.length + 1);
    return saved;
}
export const topics = () => remoteTopics.map(t => t.name);
export const authorName = () => auth.user?.username || auth.name || '';
export const topicId = name => remoteTopics.find(t => t.name === name)?.id;
export const serverStatus = () => serverError;
export const isOwn = p => !!auth.user && Number(p?.author_id) === Number(auth.user.id);
export const canEdit = p => isOwn(p) || (!!auth.user && (p?.coauthors || []).some(c => Number(c.id) === Number(auth.user.id)));
export const isOffline = id => data.offlineCollections.some(g => g.items?.some(p => String(p.id) === String(id)));
export function toggleOffline(post) { if (!post)
    return false; const exists = isOffline(post.id); update(s => { if (exists) {
    s.offlineCollections = s.offlineCollections.map(g => ({ ...g, items: g.items.filter(p => String(p.id) !== String(post.id)) })).filter(g => g.items.length);
    return;
} const date = new Date().toLocaleDateString('ru-RU'); let group = s.offlineCollections.find(g => g.date === date); if (!group) {
    group = { id: 'collection-' + Date.now(), date, title: 'Подборка от ' + date, items: [] };
    s.offlineCollections.unshift(group);
} group.items.push({ id: post.id, title: post.title, author: post.author, excerpt: post.excerpt, topic: post.topic, tags: post.tags || [], content: post.content, savedAt: Date.now() }); }); return !exists; }
export function addDraft(draft) { return update(s => { const idx = s.localDrafts.findIndex(d => String(d.id) === String(draft.id)); const record = { id: draft.id, updated: Date.now(), data: { ...draft } }; if (idx < 0)
    s.localDrafts.unshift(record);
else
    s.localDrafts[idx] = record; }); }
export function deleteDraft(id) { update(s => { s.localDrafts = s.localDrafts.filter(d => String(d.id) !== String(id)); }); }
export function getDraft(id) { const item = data.localDrafts.find(d => String(d.id) === String(id)); return item?.data ? { id: item.id, ...item.data } : null; }

// Адаптер формата API -> текущий формат карточек/читалки.
// Это позволяет не переписывать страницы и CSS при подключении FastAPI.
export function mapServerPost(p) {
    const names = p.topic_names || p.topic_ids.map(id => remoteTopics.find(t => t.id === id)?.name).filter(Boolean);
    return {
        id: p.id, author_id: p.author_id, author: p.author_username,
        coauthors: p.coauthors || [], editRevision: p.edit_revision || 1,
        authorIsActive:p.author_is_active, authorBio:p.author_bio, authorCity:p.author_city, authorSite:p.author_other_site,
        initials: p.author_username.slice(0, 2).toUpperCase(), color: '#e5dcd3',
        title: p.title, excerpt: p.summary || '', content: p.content_md,
        kind: p.format, format: p.format, topic: names[0] || '', topics: names,
        tags: p.tag_names, coverImage: p.cover_url, parentId: p.parent_id,
        isServer: true, createdAt: new Date(p.published_at).getTime(),
        minutes: Math.max(1, Math.ceil(p.content_md.split(/\s+/).length / 180)),
        time: new Date(p.published_at).toLocaleDateString('ru-RU'),
        views: p.views_count, commentsCount: p.comments_count || 0, score: Number(p.score || 0),
    };
}
export function rememberPost(p) {
    const mapped = mapServerPost(p);
    remotePosts = [mapped, ...remotePosts.filter(row => String(row.id) !== String(p.id))];
    collections.mine = collections.mine.filter(row=>String(row.id)!==String(p.id));
    if (canEdit(mapped)) collections.mine.unshift(mapped);
    popular = [mapped, ...popular.filter(row=>String(row.id)!==String(p.id))].sort((a,b)=>(b.views||0)-(a.views||0)||(b.createdAt||0)-(a.createdAt||0)).slice(0,5);
    return mapped;
}
export async function refreshHome() {
    const [authors, items] = await Promise.allSettled([request('/authors/top'), listPosts({limit:5, sort:'popular'})]);
    if (authors.status === 'fulfilled') remoteAuthors=authors.value;
    if (items.status === 'fulfilled') popular=items.value.map(mapServerPost);
}
export async function hydrate() {
    // Запрашиваем текущего пользователя, каталог и темы при каждом старте сайта.
    // Ошибка /auth/me 401 ожидаема для гостя и НЕ означает падение API.
    const [me, topicResult, postResult, authorsResult, tagsResult, popularResult] = await Promise.allSettled([
        getSession(), listTopics(), listPosts({limit: 100}), request('/authors/top'), listTags(), listPosts({limit:5, sort:'popular'}),
    ]);
    if (me.status === 'fulfilled') setRemoteProfile(me.value);
    else updateSession({signedIn: false, user: null, name: ''});
    if (topicResult.status === 'fulfilled') remoteTopics = topicResult.value;
    else remoteTopics = [];
    if (postResult.status === 'fulfilled') remotePosts = postResult.value.map(mapServerPost);
    else remotePosts = [];
    remoteAuthors = authorsResult.status === 'fulfilled' ? authorsResult.value : [];
    remoteTags = tagsResult.status === 'fulfilled' ? tagsResult.value : [];
    popular = popularResult.status === 'fulfilled' ? popularResult.value.map(mapServerPost) : [];
    profiles.clear();
    try { await loadSocial(); } catch { socialReady=false; }
    serverError = topicResult.status === 'rejected' || postResult.status === 'rejected'
        ? 'Сервер API недоступен. Запусти FastAPI и проверь /api/health.' : '';
}
export function setRemoteProfile(user) {
    updateSession({signedIn: true, user, name: user.username});
    // Profile values come only from the authenticated API response.
    for (const p of allCachedPosts()) if (Number(p.author_id)===Number(user.id)) {
        p.author=user.username; p.authorBio=user.bio; p.authorCity=user.city; p.authorSite=user.other_site;
    }
}
