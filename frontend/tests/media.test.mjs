import test from 'node:test';
import assert from 'node:assert/strict';
import {safeImage} from '../src/shared/html.js';
import {markdownToHtml} from '../src/shared/markdown.js';
import {postCard} from '../src/components/card.js';
import {newDraft, openDraft} from '../src/pages/editor.js';
import {addDraft} from '../src/store.js';
import {uploadImage} from '../src/api/media.js';

const url = '/api/v1/uploads/0123456789abcdef0123456789abcdef.webp';
const post = {id: 1, title: 'Тест', author: 'tester', content: 'Текст публикации'};

test('no cover: no img or cover element, text stays visible', () => {
    const html = postCard({...post, coverImage: null});
    assert.doesNotMatch(html, /<img|class="post-cover"/);
    assert.match(html, /no-cover/);
    assert.match(html, /card-excerpt.*Текст публикации/);
});
test('uploaded cover and markdown image accept same-origin media URL', () => {
    assert.equal(safeImage(url), url);
    assert.match(postCard({...post, coverImage:url}), /class="post-cover"/);
    assert.match(markdownToHtml(`![Фото](${url})`), /<img src="\/api\/v1\/uploads\//);
    assert.equal(safeImage('/api/v1/uploads/../evil'), '');
});
test('no phantom topic when the server has no topics', () => {
    assert.deepEqual(newDraft().topics, []);
    addDraft({id:'legacy', topics:[null, '', 'Наука'], tags:[]});
    assert.deepEqual(openDraft('legacy').topics, ['Наука']);
});
test('upload sends bytes, cookies and CSRF without JSON encoding', async () => {
    const oldFetch = globalThis.fetch, oldDocument = globalThis.document;
    globalThis.document = {cookie:'postik_csrf=test'};
    const file = new Blob(['image'], {type:'image/png'});
    globalThis.fetch = async (path, options) => {
        assert.equal(path, '/api/v1/uploads');
        assert.equal(options.body, file);
        assert.equal(options.credentials, 'include');
        assert.equal(options.headers['Content-Type'], 'image/png');
        assert.equal(options.headers['X-CSRF-Token'], 'test');
        return new Response(JSON.stringify({url}), {status:201, headers:{'content-type':'application/json'}});
    };
    try { assert.equal(await uploadImage(file), url); }
    finally { globalThis.fetch = oldFetch; globalThis.document = oldDocument; }
});
