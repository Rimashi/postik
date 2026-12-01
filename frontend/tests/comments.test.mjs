import test from 'node:test';
import assert from 'node:assert/strict';
import { comments, commentsStatus, commentCount, loadComments, submitComment, update, rememberPost } from '../src/store.js';
import { postCard } from '../src/components/card.js';
import { commentTree, branchHTML, renderArticle } from '../src/pages/article.js';

const post = {id:42,author_id:2,author_username:'author',title:'Article',summary:'',content_md:'Text',format:'article',cover_url:null,topic_ids:[],tag_names:[],parent_id:null,published_at:'2026-11-30T10:00:00Z',views_count:10,comments_count:1};
const first = {id:10,post_id:42,parent_id:null,author_id:2,author_username:'author',text:'<script>bad</script>',created_at:'2026-11-30T10:00:00Z'};
const json = (data,status=200) => new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
test('comments use server, not legacy local storage; replies and counts work',async()=>{
    const oldFetch=globalThis.fetch, oldDocument=globalThis.document;
    globalThis.document={cookie:'postik_csrf=test'};
    update(s=>s.customComments.push({id:777,post:42,text:'local legacy'}));
    const mapped=rememberPost(post);
    assert.match(postCard(mapped), /Комментарии[^>]*>.* 1<\/a>/);
    globalThis.fetch=async (url,options)=>{
        assert.equal(url,'/api/v1/posts/42/comments');
        if(options.method==='POST'){
            assert.equal(options.credentials,'include');
            assert.equal(options.headers['X-CSRF-Token'],'test');
            assert.deepEqual(JSON.parse(options.body),{text:'Answer',parent_id:10});
            return json({...first,id:11,parent_id:10,text:'Answer'},201);
        }
        return json([first]);
    };
    try {
        await loadComments(42);
        assert.equal(commentsStatus(42),'ready');
        assert.equal(comments(42).length,1);
        assert.match(commentTree(42),/&lt;script&gt;bad/);
        assert.doesNotMatch(commentTree(42),/local legacy|<script>/);
        await submitComment(42,'Answer',10);
        assert.equal(commentCount(42),2);
        assert.match(branchHTML(42,10),/Answer/);
        assert.match(postCard(mapped), /Комментарии[^>]*>.* 2<\/a>/);
        globalThis.fetch=async()=>json({detail:'error'},500);
        await assert.rejects(loadComments(42));
        assert.equal(commentsStatus(42),'error');
        assert.match(renderArticle(42),/Не удалось загрузить комментарии/);
        await assert.rejects(submitComment(42,'not saved'));
        assert.equal(comments(42).length,2);
    }finally{globalThis.fetch=oldFetch;globalThis.document=oldDocument;}
});
