import test from 'node:test';
import assert from 'node:assert/strict';
import { updateSession, state } from '../src/store.js';
import { draft, newDraft, updateCurrentDraft, syncDraft, openServerDraft, clearDraft, renderEditor, draftList } from '../src/pages/editor.js';
import { resolve } from '../src/router.js';
import { safeImage } from '../src/shared/html.js';
import { safeUrl } from '../src/shared/markdown.js';
import { uploadImage } from '../src/api/media.js';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}});
const base={id:81,title:'Server draft',summary:null,content_md:'original',status:'draft',is_owner:true,edit_revision:1,format:'article',topic_names:[],tag_names:[],parent_id:null,cover_url:null};
test('draft synchronization, account scoping and conflicts preserve local text',async()=>{
    const oldFetch=globalThis.fetch, oldDocument=globalThis.document, oldStorage=globalThis.localStorage;
    const cache={};globalThis.localStorage={getItem:k=>cache[k]??null,setItem:(k,v)=>{cache[k]=v;}};
    globalThis.document={cookie:'postik_csrf=token',getElementById:()=>null};
    updateSession({signedIn:true,user:{id:5,username:'owner'}});
    try {
        newDraft();updateCurrentDraft('title','Server draft');updateCurrentDraft('content','original');
        let seen=[];
        globalThis.fetch=async (url,options)=>{seen.push([url,options.method,JSON.parse(options.body)]);assert.equal(options.headers['X-CSRF-Token'],'token');return json(base,201);};
        await syncDraft();
        assert.equal(draft().serverId,81);assert.equal(draft().revision,1);assert.equal(draft().dirty,false);
        assert.equal(seen[0][0],'/api/v1/work');assert.equal(seen[0][2].content_md,'original');
        updateCurrentDraft('content','unsynced edit');
        globalThis.fetch=async (url,options)=>{assert.equal(url,'/api/v1/work/81');assert.equal(JSON.parse(options.body).edit_revision,1);return json({detail:'Conflict'},409);};
        await assert.rejects(syncDraft(),/Conflict/);
        assert.ok(state().localDrafts.some(r=>r.data.content==='unsynced edit'));
        assert.match(draftList(),/Server draft/);
        globalThis.fetch=async()=>json({...base,edit_revision:2,content_md:'remote edit'});
        await openServerDraft(81);assert.equal(draft().content,'remote edit');
        assert.ok(state().localDrafts.some(r=>r.data.content==='unsynced edit'));
        updateSession({signedIn:true,user:{id:6,username:'other'}});
        assert.doesNotMatch(draftList(),/Server draft/);
        assert.notEqual(draft().content,'remote edit');
        assert.equal(resolve('/editor/81').id,'81');
    } finally {clearDraft();globalThis.fetch=oldFetch;globalThis.document=oldDocument;globalThis.localStorage=oldStorage;}
});
test('coauthor saves only text; blocked material is read-only',async()=>{
    const oldFetch=globalThis.fetch,oldDocument=globalThis.document;
    globalThis.document={cookie:'postik_csrf=token',getElementById:()=>null};
    updateSession({signedIn:true,user:{id:6,username:'member'}});
    try{
        globalThis.fetch=async()=>json({...base,is_owner:false});await openServerDraft(81);
        assert.doesNotMatch(renderEditor(),/data-act="publish"/);
        updateCurrentDraft('content','new text');
        globalThis.fetch=async (url,options)=>{assert.deepEqual(JSON.parse(options.body),{content_md:'new text',edit_revision:1});return json({...base,is_owner:false,edit_revision:2,content_md:'new text'});};
        await syncDraft();
        globalThis.fetch=async()=>json({...base,status:'blocked',moderation_reason:'<bad>'});await openServerDraft(81);
        const html=renderEditor();assert.match(html,/work-editor-fields" disabled/);assert.match(html,/&lt;bad&gt;/);assert.doesNotMatch(html,/data-act="publish"/);
    }finally{clearDraft();globalThis.fetch=oldFetch;globalThis.document=oldDocument;}
});
test('private media URLs use the draft upload route and safe allowlist',async()=>{
    const oldFetch=globalThis.fetch,oldDocument=globalThis.document;
    const url='/api/v1/uploads/private/81/'+'a'.repeat(32)+'.webp';
    assert.equal(safeImage(url),url);assert.equal(safeUrl(url),url);assert.equal(safeImage('/api/v1/uploads/private/../x.webp'),'');
    globalThis.document={cookie:'postik_csrf=token'};
    try {globalThis.fetch=async(path,options)=>{assert.equal(path,'/api/v1/uploads?post_id=81');assert.equal(options.headers['X-CSRF-Token'],'token');return json({url},201);};assert.equal(await uploadImage(new Blob(['test'],{type:'image/png'}),81),url);}
    finally{globalThis.fetch=oldFetch;globalThis.document=oldDocument;}
});
