import test from 'node:test';
import assert from 'node:assert/strict';
import { canEdit, isOwn, updateSession, rememberPost, loadCollection, followArticleAuthors, followableAuthorIds } from '../src/store.js';
import { selectedPosts } from '../src/pages/feed.js';
import { authorLinks, postCard } from '../src/components/card.js';
import { renderArticle, articleFollowButton } from '../src/pages/article.js';
import { listInvitations, inviteAuthor, decideInvitation, removeMember, renderInvitations, memberPanel } from '../src/pages/coauthors.js';
import { resolve } from '../src/router.js';
const post={id:42, author_id:2,author_username:'main_author',title:'Shared post',summary:'',content_md:'## Hello',format:'article',cover_url:null,topic_ids:[],tag_names:[],parent_id:null,published_at:'2026-12-01T10:00:00Z',coauthors:[{id:3,username:'coauthor'}],edit_revision:4};
const json = data => new Response(JSON.stringify(data),{status:200,headers:{'content-type':'application/json'}});
test('coauthor links, editing permissions and own publications use real IDs',async()=>{
    const oldFetch=globalThis.fetch;
    try {
        updateSession({signedIn:true,user:{id:3,username:'coauthor'}});
        const p=rememberPost(post);
        assert.equal(p.editRevision,4); assert.equal(canEdit(p),true);assert.equal(isOwn(p),false);
        const html=postCard(p);
        assert.match(html,/href="\/users\/main_author"/);assert.match(html,/href="\/users\/coauthor"/);assert.match(html,/title="Соавтор"/);
        assert.match(renderArticle(42),/data-act="collab-edit"/);assert.doesNotMatch(renderArticle(42),/data-act="collab-manage"/);
        globalThis.fetch=async url=>{assert.match(url,/collection=mine/);return json([post]);};
        await loadCollection('mine');assert.equal(selectedPosts('mine')[0].id,42);
        updateSession({signedIn:true,user:{id:2,username:'main_author'}});
        assert.equal(isOwn(p),true);assert.match(renderArticle(42),/data-act="collab-manage"/);
        updateSession({signedIn:true,user:{id:4,username:'other'}});
        assert.equal(canEdit(p),false);assert.doesNotMatch(renderArticle(42),/data-act="collab-edit"/);
        assert.match(authorLinks({...p,coauthors:[{id:9,username:'<script>'}]}),/&lt;script&gt;/);
    } finally {globalThis.fetch=oldFetch;}
});
test('invitation actions use authenticated CSRF API and escaped names',async()=>{
    const oldFetch=globalThis.fetch,oldDocument=globalThis.document;
    const rows=[{post_id:42,title:'<Article>',owner:'main_author',status:'pending'}];
    const seen=[];
    updateSession({signedIn:true,user:{id:3,username:'coauthor'}});
    globalThis.document={cookie:'postik_csrf=token'};
    globalThis.fetch=async(url,options)=>{
        seen.push([url,options.method,options.body]);assert.equal(options.credentials,'include');
        if(options.method!=='GET') assert.equal(options.headers['X-CSRF-Token'],'token');
        return json(options.method==='GET'?rows:{ok:true});
    };
    try {
        assert.equal(resolve('/coauthorship').page,'coauthorship');
        assert.match(renderInvitations(await listInvitations()),/&lt;Article&gt;/);
        assert.match(renderInvitations(rows),/data-value="accept"/);
        assert.doesNotMatch(renderInvitations([{...rows[0],status:'accepted'}]),/data-value="accept"/);
        assert.match(memberPanel(42,[{user_id:3,username:'<unsafe>',status:'pending'}]),/&lt;unsafe&gt;/);
        await inviteAuthor(42,'coauthor');await decideInvitation(42,'accept');await removeMember(42,3);
        assert.deepEqual(seen.map(x=>x[1]),['GET','POST','PUT','DELETE']);
        assert.deepEqual(JSON.parse(seen[1][2]),{username:'coauthor'});
        assert.deepEqual(JSON.parse(seen[2][2]),{action:'accept'});
    } finally {globalThis.fetch=oldFetch;globalThis.document=oldDocument;}
});

test('coauthor biography and collective subscription preserve existing follows',async()=>{
    const oldFetch=globalThis.fetch, oldDocument=globalThis.document;
    try {
        updateSession({signedIn:true,user:{id:99,username:'reader'}});
        const p=rememberPost({...post,coauthors:[{id:3,username:'coauthor',bio:'<bio>',city:'Москва',other_site:'В разработке'}]});
        assert.match(renderArticle(42),/&lt;bio&gt;/);assert.match(renderArticle(42),/Москва/);assert.match(renderArticle(42),/В разработке/);
        assert.match(articleFollowButton(p),/Подписаться на всех авторов/);
        globalThis.document={cookie:'postik_csrf=token'};
        globalThis.fetch=async (url,options)=>{
            if(options.method==='GET') return json({following:[2,8],saved:[],interests:[],votes:{},comment_votes:{}});
            assert.match(url,/social\/posts\/42\/follows$/);assert.equal(options.method,'PUT');assert.equal(options.headers['X-CSRF-Token'],'token');
            return json({following:[2,3,8],author_ids:[2,3]});
        };
        await followArticleAuthors(42);
        assert.match(articleFollowButton(p),/disabled.*Вы подписаны на всех/);
        updateSession({signedIn:true,user:{id:2,username:'main_author'}});
        assert.deepEqual(followableAuthorIds(p),[3]);
        assert.deepEqual(followableAuthorIds({...p,coauthors:[{id:3,is_active:false}]}),[]);
    } finally {globalThis.fetch=oldFetch;globalThis.document=oldDocument;}
});
