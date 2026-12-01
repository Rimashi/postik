import test from 'node:test';
import assert from 'node:assert/strict';
import { changeSocial, follows, bookmarked, interested, myVote, loadSocial, loadCollection, updateSession, rememberPost, setRemoteProfile, loadProfile, state } from '../src/store.js';
import { selectedPosts } from '../src/pages/feed.js';
import { postCard } from '../src/components/card.js';
import { renderArticle } from '../src/pages/article.js';
import { settingsPage, profilePage } from '../src/pages/account.js';
import { markdownWithHeadings } from '../src/shared/markdown.js';
import { applyAccountMenu } from '../src/shared/account-menu.js';
import { startRouter, navigate } from '../src/router.js';
const json = data => new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});
const post={id:42,author_id:2,author_username:'author',author_bio:'<Bio>',author_city:'Столица мира',author_other_site:'В разработке',title:'Article',summary:'',content_md:'## Intro\n\nText',format:'article',cover_url:null,topic_ids:[],tag_names:[],parent_id:null,published_at:'2026-11-30T10:00:00Z',views_count:10,comments_count:2,score:3};
test('account-scoped votes, follows, interests and bookmarks use API and not local storage', async()=>{
    const oldFetch=globalThis.fetch, oldDocument=globalThis.document;
    globalThis.document={cookie:'postik_csrf=test'};
    let remote={following:[2],saved:[42],interests:[1],votes:{42:1},comment_votes:{10:-1}};
    // Legacy storage is ignored, never used to attribute a previous visitor's actions.
    state().following=['legacy']; state().votes={42:-1};
    updateSession({signedIn:true,user:{id:5,username:'reader'}});
    const mapped=rememberPost(post);
    globalThis.fetch=async (url,options)=>{
        if(url.endsWith('/social/me')) return json(remote);
        if(url.includes('collection=following')) return json([post]);
        assert.equal(options.method,'PUT'); assert.equal(options.credentials,'include'); assert.equal(options.headers['X-CSRF-Token'],'test');
        const body=JSON.parse(options.body);
        if(url.endsWith('/posts/42/vote')) {assert.equal(body.value,0); return json({value:0,score:2});}
        if(url.endsWith('/follows/2')) {assert.equal(body.enabled,false);return json({enabled:false});}
        throw new Error(url);
    };
    try {
        await loadSocial(); assert.ok(follows(2)); assert.ok(bookmarked(42)); assert.ok(interested(1)); assert.equal(myVote(42),1); assert.equal(myVote(10,true),-1);
        assert.match(postCard(mapped), /reaction up chosen/); assert.match(postCard(mapped), /<span>3<\/span>/); // public score not counted twice
        await loadCollection('following'); assert.equal(selectedPosts('following')[0].id,42);
        await changeSocial('posts',42,1); assert.equal(myVote(42),0);assert.equal(mapped.score,2);
        await changeSocial('follows',2); assert.equal(follows(2),false);assert.equal(state().votes[42],-1);assert.deepEqual(state().following,['legacy']);
        updateSession({signedIn:false,user:null}); assert.equal(bookmarked(42),false); assert.equal(myVote(10,true),0); assert.equal(selectedPosts('following').length,0);
        await assert.rejects(changeSocial('posts',42,1),/Войдите/);
        updateSession({signedIn:true,user:{id:6,username:'other'}});
        remote={following:[],saved:[],interests:[],votes:{},comment_votes:{}}; await loadSocial();assert.equal(myVote(42),0);assert.equal(bookmarked(42),false);
    } finally {globalThis.fetch=oldFetch;globalThis.document=oldDocument;}
});
test('profile uses server fields and article renders author metadata safely',()=>{
    setRemoteProfile({id:2,username:'author',bio:'О себе',city:'столица мира',other_site:'в разработке'});
    assert.match(settingsPage(), /value="столица мира"/);assert.match(settingsPage(), /value="в разработке"/);
    rememberPost(post);
    const article=renderArticle(42);
    assert.match(article,/&lt;Bio&gt;/);assert.match(article,/<span>Город:<\/span> Столица мира/);assert.match(article,/<span>Сайт:<\/span> В разработке/);assert.doesNotMatch(article,/<Bio>/);
});
test('automatic anchors match parsed headings, excluding fenced code and allowing h4',()=>{
    const {html,headings}=markdownWithHeadings('# A\n```\n## not a heading\n```\n#### **B**\n## <safe>\n## A');
    assert.deepEqual(headings.map(x=>x.anchor),['chapter-0','chapter-1','chapter-2','chapter-3']);
    assert.deepEqual(headings.map(x=>x.label),['A','B','&lt;safe&gt;','A']);
    for (const {anchor} of headings) assert.ok(html.includes(`id="${anchor}"`));
});
test('same-page anchor history does not re-render the route; account toggles header only',()=>{
    const old={window:globalThis.window,location:globalThis.location,history:globalThis.history};
    let changed=0, scrolls=0, pop;
    globalThis.location={pathname:'/posts/42',hash:''};
    globalThis.window={addEventListener:(name,fn)=>{if(name==='popstate')pop=fn;},scrollTo:()=>scrolls++};
    globalThis.history={pushState:(_a,_b,path)=>{[location.pathname,location.hash='']=path.split('#');},replaceState:()=>{}};
    try {
        startRouter(()=>changed++);assert.equal(changed,1);
        location.hash='#chapter-2';pop();assert.equal(changed,1);assert.equal(scrolls,0);
        location.hash='';pop();assert.equal(changed,1);
        navigate('/posts/43');assert.equal(changed,2);assert.equal(scrolls,1);
        location.pathname='/posts/42';pop();assert.equal(changed,3);
        const panel={hidden:true};const attrs={};const root={querySelector:s=>s==='#account-menu'?panel:{setAttribute:(k,v)=>attrs[k]=v}};
        applyAccountMenu(root,true);assert.equal(panel.hidden,false);assert.equal(attrs['aria-expanded'],'true');
        applyAccountMenu(root,false);assert.equal(panel.hidden,true);assert.equal(scrolls,1);assert.equal(changed,3);
    } finally {Object.assign(globalThis,old);}
});

test('public profile labels metadata, escapes values and omits absent fields', async()=>{
    const oldFetch=globalThis.fetch;
    let user={id:2,username:'author',bio:'О себе',city:'<City>',other_site:'<Site>'};
    globalThis.fetch=async url=>url.includes('/users/')?json(user):json([]);
    try {
        await loadProfile('author');
        const page=profilePage('author');
        assert.match(page, /<span>Город:<\/span> &lt;City&gt;/);
        assert.match(page, /<span>Личный сайт:<\/span> &lt;Site&gt;/);
        assert.doesNotMatch(page, /<City>|<Site>/);
        user={...user,city:null,other_site:''};
        await loadProfile('author');
        assert.doesNotMatch(profilePage('author'), /Город:|Личный сайт:/);
    } finally {globalThis.fetch=oldFetch;}
});
