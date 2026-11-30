import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAdmin, loadAdmin, resetAdmin, adminSubmit, adminAction } from '../src/pages/admin.js';
import { hydrate, updateSession } from '../src/store.js';
import { renderHome } from '../src/pages/home.js';
import { resolve } from '../src/router.js';

const json = data => new Response(JSON.stringify(data), {status:200, headers:{'content-type':'application/json'}});
test('admin route and role gate', () => {
    assert.deepEqual(resolve('/admin'), {page:'moderation'});
    updateSession({signedIn:true, user:{id:5,role:'user'}});
    assert.match(renderAdmin(), /Доступ ограничен/);
    updateSession({signedIn:true, user:{id:5,role:'admin'}});
    assert.match(renderAdmin(), /Журнал действий/);
});
test('admin list and mutation use actual API with CSRF and escape names', async () => {
    const oldFetch=globalThis.fetch, oldDocument=globalThis.document;
    globalThis.document={cookie:'postik_csrf=test'};
    let writes=0;
    globalThis.fetch=async (url, options) => {
        if(url.startsWith('/api/v1/admin/overview')) return json({users:1,posts:2});
        if(url.startsWith('/api/v1/admin/taxonomy/topics')) {
            if(options.method==='POST') { writes++; assert.equal(options.headers['X-CSRF-Token'],'test'); assert.deepEqual(JSON.parse(options.body),{name:'Дизайн'}); }
            return json([{id:1,name:'<img onerror=evil>',slug:'test',enabled:true,posts_count:0}]);
        }
        throw new Error(url);
    };
    try {
        updateSession({signedIn:true,user:{id:5,role:'admin'}});
        resetAdmin(); await loadAdmin(()=>{});
        assert.match(renderAdmin(), /Пользователи/);
        await adminAction({dataset:{act:'admin-tab',value:'topics'}},()=>{},()=>{},async()=>{});
        assert.match(renderAdmin(), /&lt;img onerror=evil&gt;/);
        assert.doesNotMatch(renderAdmin(), /<img onerror/);
        await adminSubmit('admin-create',{name:'Дизайн'},()=>{},()=>{},async()=>{});
        assert.equal(writes,1);
    } finally {globalThis.fetch=oldFetch;globalThis.document=oldDocument;}
});
test('home uses server ranking, not fictitious authors', async () => {
    const oldFetch=globalThis.fetch, oldDocument=globalThis.document;
    globalThis.document={cookie:''};
    const post={id:1,author_id:2,author_username:'real_author',title:'Реальная статья',summary:'',content_md:'Текст',format:'article',cover_url:null,topic_ids:[],topic_names:[],tag_names:[],parent_id:null,published_at:'2026-11-30T10:00:00Z',views_count:10};
    globalThis.fetch=async url => {
        if(url.includes('/auth/me')) return new Response('{}',{status:401,headers:{'content-type':'application/json'}});
        if(url.includes('/authors/top')) return json([{username:'real_author',posts_count:1,views_count:10}]);
        if(url.includes('/posts?')) return json([post]);
        return json([]);
    };
    try {
        await hydrate(); const html=renderHome();
        assert.match(html,/real_author/); assert.match(html,/Реальная статья/);
        assert.doesNotMatch(html,/Алексей Морозов|Анна Лис|Миша Орлов/);
        globalThis.fetch=async url=>url.includes('/auth/me')?new Response('{}',{status:401}):json([]);
        await hydrate(); assert.match(renderHome(),/Пока нет авторов/);
    } finally {globalThis.fetch=oldFetch;globalThis.document=oldDocument;}
});
