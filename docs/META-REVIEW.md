# Meta Business Verification + App Review package (Smart Marketing Agent)

App ID 1509781174345472 (public). No secrets or credentials in this file.
Sources: Meta App Review process and submission walkthrough on developers.facebook.com (resp-plat-initiatives), Business Verification page (development/release/business-verification).

## 1. What we request (only what the app demos)
| Permission | Why | Where it is used in the app |
|---|---|---|
| `pages_show_list` | Let a merchant pick which of their Facebook Pages the post goes to | connect.html (link), `/api/meta/pages`, page choice at publish |
| `pages_manage_posts` | Publish a post the merchant wrote and approved to their own Page | `/api/meta/publish`, calendar.html approval step |
Not requested now: Instagram permissions, ads permissions, `pages_read_engagement` (add only when an analytics feature exists). Timed scheduling needs no extra permission; build it before or after review, but do not demo it until it exists.
Allowed-usage statement: the app posts only content the Page admin wrote or generated and then approved explicitly; one post per click; nothing is posted or spent automatically.

## 2. Use case text (paste into each permission box)
`pages_show_list`: "After the user logs in with Facebook, we list the Pages they manage so they can choose where their approved post is published. We do not store the list."
`pages_manage_posts`: "A merchant drafts a post in our content calendar, submits it, and explicitly approves it. Only then can they press Publish, which posts that single text to the Page they chose. We never post without that approval, never edit or delete existing posts, and the user can disconnect any time."

## 3. Screencast script (one video per permission, or one video covering both; 1080p; show the app UI with English captions because the UI is Arabic)
1. Open https://mohsenalariqy.github.io/Ai/connect.html (caption: "Connect page").
2. Click Facebook "اربط" (caption: "Connect Facebook"). Show the Facebook login dialog and the permission screen listing Pages access; click Continue. Show returning to the app: status "linked".
3. Open the content calendar; create a draft post; caption each button (Submit for approval, Approve).
4. Submit, then Approve (caption: "User explicitly approves this post").
5. In the explicit Page picker, choose the Page by name (pages_show_list), optionally save it as the connection default, then press the Publish button that names the selected Page (pages_manage_posts).
6. Open the Facebook Page in another tab and show the published post.
7. Click Disconnect; show status "not linked". Show delete.html and privacy.html.
Current app-side segment prepared separately: `smart-marketer-app-flow-en-v2.mp4` (36 seconds, 223 KB) shows the draft → submit → approve → explicit Page picker → published flow. The final submission video still needs Mohsen's continuous recording of the real Facebook consent screens and the real Page post.

## 4. Review notes (paste in the notes box)
"The app is a marketing assistant for merchants. Test steps: 1) sign in with the test account provided in the credentials field; 2) open Connect > Facebook > Connect and log in with the Facebook test user; 3) open Calendar, create a draft, Submit, Approve; 4) choose the Page and click Publish; 5) verify the post on the Page. All UI text is Arabic; each step has an English caption in the screencast. Data deletion: privacy.html and delete.html, callbacks /meta/deauthorize and /meta/data-deletion."

## 5. Test credentials plan
- Create a Facebook test user and a test Page for the app (App Dashboard > App roles > Test users). Give the reviewer the app test account (email and password) through the submission's credentials field only, never in chat or the repo.
- Make at least one successful API call per requested permission within 30 days before submitting (Graph API Explorer or the app) with a role holder.

## 6. Required settings and policy pages (status)
- Privacy policy URL: https://mohsenalariqy.github.io/Ai/privacy.html (live).
- Data deletion instructions URL: https://mohsenalariqy.github.io/Ai/delete.html (live).
- Deauthorize and data-deletion callbacks: https://connect.itmamsa3.workers.dev/meta/deauthorize and /meta/data-deletion (live; Mohsen must register them in the dashboard).
- App icon 1024x1024, category, contact email, app domain: done by Mohsen.
- Terms: https://mohsenalariqy.github.io/Ai/terms.html.

## 7. Business Verification
Needed because the app will be used by Pages of businesses other than the app owner (Advanced Access). The verification itself runs in Meta Business Manager by an Admin of the Business, with official business documents (legal name, address, phone/website match) chosen by the owner. Path pending the owner's answer on which entity and documents to use.
Order: (a) connect the app to a Business (Settings > Basic > Verification), (b) complete Business Verification, (c) submit App Review. Review is limited to 3 open submissions at once. Do not promise dates.

## 8. Risks to know
- Rejection is common on the first try: missing captions, a flow the reviewer cannot reproduce, or a requested permission not shown in the video.
- Changing app settings after submitting may trigger re-review.
- Arabic UI needs captions; reviewers must be able to reach the app without a regional block.

## Update 2026-12-08: publishing model (supersedes "nothing is posted automatically" above)

- Trial week: every organic post requires explicit per-post approval by the merchant.
- After the trial week, ONLY for merchants who gave a separate, unchecked-by-default consent (at signup or in the calendar), the agent publishes already-scheduled ORGANIC Facebook Page posts, max 3 per day, to the Page the merchant chose.
- Safeguards: (a) one-time consent recorded with time; (b) one-click pause/revoke, which returns scheduled posts to draft; (c) every automatic post is logged (actor: agent) and badged in the calendar.
- Paid or sponsored campaigns never auto-start; they always need explicit approval.
- The review video for this mode must show: signup consent checkbox, trial mode panel, auto mode panel, pause button, the "published by agent" badge. Submission mode (manual-only first vs this) is pending the owner's decision.
