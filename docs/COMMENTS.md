# Comments and mobile navigation (0.6.3)

- `GET /api/v1/posts/{id}/comments` reads a discussion for a visible post, ordered by date and ID.
- `POST /api/v1/posts/{id}/comments` accepts `text` (1–4000 characters after trimming) and optional `parent_id`. Requires existing authenticated cookie session and CSRF. Author and timestamp are assigned on the server. Replies must belong to the same post.
- Comments and parent relationships are persistent in PostgreSQL (`0005_comments`, after `0004_admin`). The post DTO includes `comments_count`, obtained in the post query. Hidden posts return 404 for both routes. Existing user and post records are not modified by the migration.
- The frontend retrieves comments on article navigation, shows loading/error/retry states, and waits for a successful response before adding a comment. Existing thread UI is retained. The feed uses the server count.
- Old browser-only comments are not imported, and remain untouched in local storage. Comment ratings, post ratings and subscriptions are still local. The discussion is loaded as a complete list for the current MVP; pagination, comment editing/deletion/moderation and abuse controls are future work.
- The mobile menu overlays the existing DOM, dims the background, locks scrolling, restores scroll on close, and closes on backdrop, Escape, route changes and crossing the desktop breakpoint. The menu itself can scroll on a short screen.

## Staging acceptance

1. CI must pass including PostgreSQL migration and integration tests. Existing CD runs Alembic upgrade with the new image. Do not manually downgrade the database: `0005_comments` downgrade deletes comments. Older application images do not expose server comments and may not recognize the newer migration revision.
2. Verify Alembic current shows `0005_comments (head)` and health returns OK.
3. Post a comment, refresh, open the same publication in a different browser/session and reply. Confirm the count in the feed, and that unauthorized writes fail. A hidden publication must not expose comments.
4. On mobile, scroll down a long article, open the burger menu, try swiping the background, and close via the scrim and via the burger. The reading position must remain unchanged. Test a short viewport and navigation through menu links. Check iOS Safari and Android separately.
