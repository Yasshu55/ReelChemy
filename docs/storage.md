# R2 storage

Media lives in one private R2 bucket. Browsers and workers reach it only through short-lived signed URLs from `apps/web/src/lib/r2.ts`.

## Set up a test bucket

1. In the Cloudflare dashboard, open R2 and create a bucket such as `reelchemy-test`. Leave public access off, and do not choose a jurisdiction.
2. Open **Manage API tokens** and create a token with **Object Read & Write**, limited to that bucket.
3. Copy the Access Key ID and the Secret Access Key. The secret is shown only once.
4. Fill in the four `R2_` settings in `.env.local`.

## Apply the policies

The app's token cannot change bucket settings, so apply these as yourself. `wrangler login` opens your browser. In PowerShell, from the repository root:

```powershell
$bucket = "reelchemy-test"
pnpm --filter @reelchemy/web exec wrangler login
pnpm --filter @reelchemy/web exec wrangler r2 bucket cors set $bucket --file ../../infra/r2/cors.json
pnpm --filter @reelchemy/web exec wrangler r2 bucket lifecycle set $bucket --file ../../infra/r2/lifecycle.json
```

Each `set` replaces every existing rule of that kind on the bucket.

`infra/r2/*.json` use Wrangler's format. The dashboard's CORS editor expects a different one, so do not paste them there.

## Live check

Wait about 30 seconds after changing CORS, then run:

```powershell
pnpm exec vitest run tests/r2.live.test.ts
```

It writes a few tiny objects under unique keys and deletes them. It covers:

- the upload preflight, and a denied foreign origin
- exact uploads, and rejection of a longer, shorter, wrongly typed or chunked one
- separately signed HEAD, a 206 byte range, and ETag-bound reads
- unsigned access
- seven-day expiry on `raw/` and `derived/`

One run makes about 6 Class A requests (writes) and 13 Class B requests (reads), which count toward the R2 plan's monthly allowance. Do not run it routinely. Run it once, with the account owner's agreement, after changing `apps/web/src/lib/r2.ts`, `infra/r2/*.json`, the bucket or its token. `pnpm test` never contacts R2.

**Direct uploads depend on this passing.** It passed on the test bucket on 2026-12-23. If R2 ever accepts a wrong size, disable them. Use a streaming upload endpoint that enforces the size instead, as SPEC.md §6.2 requires.

The check uses Node, which sends the same requests a browser would but does not enforce CORS itself. Ticket 1.14 uploads through a real browser.

## Keys and retention

| Prefix | Content | Kept for |
|---|---|---|
| `raw/{userId}/{projectId}.{ext}` | Original upload | 7 days |
| `raw/{userId}/{styleId}.{ext}` | Uploaded reference video. Only the worker reads it, once | 7 days |
| `raw/{userId}/{projectId}/{assetId}.{ext}` | Uploaded picture or music | 7 days |
| `derived/{projectId}/{jobId}/` | `picture.png`, `picture.jpg`, `clip.mp4` or `music.m4a`, made from one picture, clip or piece of music | 7 days |
| `derived/{projectId}/{jobId}/` | `graphic.webm`, the see-through film of a graphic that a model drew, and `graphic.json`, the result of its job with three stills. The code of the graphic is not stored | 7 days |
| `derived/{projectId}/{jobId}/` | `master.mp4` and `audio.wav`, made at ingest. Written once, never replaced | 7 days |
| `derived/{projectId}/{jobId}/frames.json` | Pictures of the raw footage, or of a reference video, for the AI model | 7 days |
| `styles/users/{userId}/{styleId}/{random}.jpg` | 4 to 6 stills of a private style | Until the user deletes the style |
| `styles/themes/{style}/stills.json` | 6 stills of the reference of one of our own styles, put there by `pnpm styles:reference --store` | No limit |

Expired objects are usually removed within 24 hours of their expiry time, so the app must check `mediaExpiresAt` itself. Finished exports must not use either prefix, or they expire too. The same is true for `styles/`: no rule in `infra/r2/lifecycle.json` may cover it. Everything in the bucket is private, and a still is only given out with a signed address.

When you add a deployed origin, add its exact value to `infra/r2/cors.json` and apply it again.
