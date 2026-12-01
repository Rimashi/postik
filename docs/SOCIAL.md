# Account-scoped interactions (v0.6.4)

- Alembic `0006_social` adds five tables: subscriptions, publication votes, comment votes, bookmarks and interests. Existing posts/comments/users remain intact.
- `GET /api/v1/social/me` returns only the authenticated account's selections; `PUT /api/v1/social/{follows|bookmarks|interests}/{id}` accepts `enabled`, and `PUT /api/v1/social/{posts|comments}/{id}/vote` accepts `value` in `-1, 0, 1` (`0` removes the vote). Cookie authentication and CSRF are required for writes. Composite primary keys prevent duplicate votes/relationships. No self-follow. Hidden posts cannot receive new votes or bookmarks.
- Public scores are sums of stored votes, separate from the viewer's choice. Following and bookmarks are server-filtered feeds (up to 100 newest items in the current frontend, API supports offset).
- Profile `bio`, `city`, `other_site` are returned by the API and rendered in the author's profile and article sidebar. The site field is displayed as escaped text, not an arbitrary clickable URL.
- Only theme, local drafts and offline snapshots are intentionally device-local. Legacy local votes/follows/bookmarks/interests are not attributed to an account automatically; old browser data is not deleted.
- Article heading links use the actual Markdown output; same-path fragment navigation does not re-render the page. Desktop account menu toggles existing header DOM. Mobile avatar retains direct profile navigation.
- After CI/CD, check `alembic current` = `0006_social (head)` and test with two accounts in separate browsers: follow/unfollow, votes (switch and remove), bookmarks, interests, profile reload and author sidebar, anchors, opening/closing account menu halfway down a long article.
- No Compose or networking changes. The previous API ignores new social data if rolled back; avoid downgrading the DB, as downgrade of 0006 deletes the new tables.
