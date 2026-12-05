import test from 'node:test';
import assert from 'node:assert/strict';
import { rememberPost } from '../src/store.js';
import { feedFilters, selectedPosts, feedControls } from '../src/pages/feed.js';

test('rating tab orders positive, zero and negative scores with stable ties', () => {
    const base = {author_id: 1, author_username: 'author', title: 'Post', summary: '', content_md: 'Text', format: 'article', topic_ids: [], tag_names: [], published_at: '2026-12-01T10:00:00Z'};
    for (const [id, score, views_count] of [[1, 3, 0], [2, -1, 100], [3, 0, 5], [4, 0, 2]]) {
        rememberPost({...base, id, score, views_count});
    }
    feedFilters.sort = 'rating';
    assert.deepEqual(selectedPosts().map(p => p.id), [1, 4, 3, 2]);
    assert.match(feedControls(), /data-value="rating" class="active">По рейтингу/);
    feedFilters.sort = 'interesting';
    assert.equal(selectedPosts()[0].id, 2);
});
