# Smart Marketer backend: handover

No secret values are in this file. Names only.

## Architecture
- Static site (GitHub Pages): https://mohsenalariqy.github.io/Ai/ (Arabic, RTL). Repo: github.com/mohsenalariqy/Ai.
- One Cloudflare Worker `connect` (https://connect.itmamsa3.workers.dev), source in `workers/connect/src`, state in one KV namespace `CONNECT_KV`. Free tier only.
- Modules: `auth.mjs` (signup/login/Google, sessions, stats, account delete), `posts.mjs` (content calendar, approval workflow), `meta.mjs` (Facebook OAuth, pages, publish, deauthorize/data-deletion callbacks), `secrets.mjs` (write-only encrypted box for non-OAuth platforms), `index.mjs` (routes, Salla install/callback/webhooks).
- Approval rule: a post moves draft -> pending -> approved -> published. Only a post in `approved` (the user's explicit click) can be published, one post per call. Any edit sends it back to draft.

## Worker secrets (names only)
`SALLA_CLIENT_ID`, `SALLA_CLIENT_SECRET`, `SALLA_WEBHOOK_SIGNATURE`, `TOKEN_ENC_KEY` (64 hex chars, AES-GCM key), `META_APP_SECRET`.
Public vars in `wrangler.toml`: `META_APP_ID`, `META_CALLBACK_URL`, `PAGES_ORIGIN`, `PAGES_CONNECT`, Salla URLs, `GOOGLE_CLIENT_ID`. Optional: `META_SCOPES` (default `public_profile`), `META_GRAPH_VERSION` (default v21.0).
Set with `wrangler secret put NAME`. Deploy with `wrangler deploy` from `workers/connect`.

## Setup steps
1. Create the KV namespace and bind it as `CONNECT_KV` in `wrangler.toml`.
2. Set the five secrets above. Generate `TOKEN_ENC_KEY` with 32 random bytes in hex. Losing it makes stored tokens unreadable (users re-link).
3. Meta app: add the redirect URI `https://connect.itmamsa3.workers.dev/meta/callback`, the deauthorize callback `.../meta/deauthorize` and the data-deletion callback `.../meta/data-deletion`. Privacy URL `.../Ai/privacy.html`, data deletion instructions `.../Ai/delete.html`.
4. For real publishing set `META_SCOPES=public_profile,pages_show_list,pages_manage_posts` after Meta grants those permissions (before that they work only for users with a role on the app).
5. Run tests in `workers/connect/src`: `node posts.test.mjs`, `node secrets.test.mjs`, `node meta.test.mjs`. Live integration test: `node scripts/e2e.mjs` (throwaway account, deleted at the end).

## Routes
Auth: `/auth/signup`, `/auth/login`, `/auth/me`, `/auth/logout`, `/auth/delete`. Stats: `/api/stats`, `/api/event`. Posts: `/api/posts`, `/api/posts/create|update|action`. Meta: `/api/meta/start|status|disconnect|pages|publish`, `/meta/callback|deauthorize|data-deletion`. Secrets: `/api/secrets/put|list|delete` (values are never returned).

## Security facts
- OAuth `state` is random, single-use, bound to the starting user, expires in 10 minutes. The callback (a top-level redirect, no session header) parks the encrypted token under a one-time code; the signed-in browser claims it via `/api/meta/finish`, which refuses unless the session is the user who started the flow (blocks login-CSRF/session fixation). A failed long-lived token exchange fails the link (the short token is never kept).
- Tokens are AES-GCM encrypted at rest; no route returns them. Page tokens are fetched at publish time and not stored.
- Deauthorize and data-deletion callbacks verify Meta's `signed_request` HMAC-SHA256 with the App Secret (unit tested); a bad signature gets 400.
- Account delete wipes user, session, activity, posts, Meta token and mapping, and secret-box entries.

## Known limits
- Instagram publishing and timed scheduling are not built. Scheduling needs a Cloudflare Cron Trigger that publishes approved posts whose time has come.
- Long-lived Meta tokens are not refreshed automatically; status reports `needs_relink` within 7 days of expiry and publish returns `relink` on a Graph token error. The user re-links.
- Data-deletion callback removes the Meta link and token only; the platform account stays until the user deletes it.
- KV listing is eventually consistent, so the UI updates from operation responses.
- Salla uninstall deletion depends on Salla sending a signed webhook; not yet exercised with a real one.
- Facebook publish is untested live until Meta grants `pages_manage_posts` and a Page is linked.
- Google linking is client-side (token stays in the browser, not stored on the server).

## 2026-12-08 update: Facebook proof, Instagram, Salla
- Facebook publish is proven live for a Business-Portfolio-owned Page: the approved post moved to `published` with a Graph `remote_id` after the user selected «تيسير الرؤية للخدمات الرقمية». Publish still requires the user's explicit approved-post click and stores page name + page ID on future posts.
- Instagram has a separate OAuth path (`/api/meta/instagram/start|finish|status|accounts|publish`) that uses `META_IG_CONFIG_ID`, intentionally separate from the Facebook review configuration. It is inactive until Mohsen creates the Instagram-only Configuration and the ID is added. Publishing needs an approved Instagram post plus a public HTTPS image/video URL; `/api/media/create` stores user images in KV for 24 hours and `/media/<id>` serves them to Meta.
- Salla now binds installed stores to platform users. Easy Mode webhook tokens are still encrypted by merchant; Salla's returned owner email is hashed and matched to the signed-in platform user on first `/api/salla/status`. No token enters the browser or chat. `/api/salla/summary` returns store info, latest products, and latest orders; refresh uses a KV lock because Salla refresh tokens are single-use. `/api/salla/disconnect`, uninstall webhooks, and account deletion remove bindings.
- Salla auto-binding depends on matching Salla owner email and Smart Marketer account email. A mismatch currently blocks linking rather than guessing; resolve manually only after proving ownership.
