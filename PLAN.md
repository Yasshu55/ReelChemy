# ReelChemy · Layers 0–4

- [x] Merge the architecture decisions into [SPEC.md](SPEC.md) and [AGENTS.md](AGENTS.md). Documentation only. No database migrations or environment changes applied.
- Current implementation ticket is 2.5. Ticket 1.5 is skipped for v1, per CLAUDE.md.

## How to run a ticket

Read AGENTS.md, SPEC.md, this plan and git status first. Work in order, one unchecked row per session. Use SPEC.md for contracts and AGENTS.md for engineering rules. All commands run from the repository root. Each row includes its test file in the command. Create or edit it alongside the named files. Brace lists expand to individual paths. W = apps/web/src, A = apps/web/src/app/api, E = packages/edl/src, R = packages/remotion/src, M = workers/media-worker/src. Include the owning package.json and root pnpm-lock.yaml when dependencies change.

Every row requires its command plus **pnpm typecheck** and **pnpm test**. Only check it off after assertions pass. Record exact files, schema/env deltas and any remaining manual checks here. Default tests run offline with fixtures. Explicit live tests must fail on missing configuration and use isolated test data. Never commit secrets. The commands below are future acceptance tests, not results.

## Layer 0 · Workspace and deterministic contracts

- [x] **0.1 Bootstrap.** Create package.json, pnpm-workspace.yaml, pnpm-lock.yaml, tsconfig.base.json, vitest.config.ts, .gitignore, {apps/web,workers/media-worker,packages/edl,packages/remotion}/{package.json,tsconfig.json}, apps/web/{next.config.ts,postcss.config.mjs,src/app/layout.tsx,src/app/page.tsx,src/app/globals.css}. Pin Node 22, pnpm, matching Remotion packages, strict TS and checked worker JS. Wire root test, typecheck and Playwright scripts. DoD — `pnpm exec vitest run tests/workspace.test.ts` finds four packages, browser-safe shared imports and only Zod in EDL runtime dependencies.
  - Files: all files named above, plus tsconfig.json (root tests, scripts and config), .gitattributes (LF endings), tests/workspace.test.ts, and one placeholder each in packages/edl/src/index.ts, packages/remotion/src/index.ts and workers/media-worker/src/index.mjs so every package type-checks.
  - Pins: Node >=22.19 <23 (Wrangler's minimum), pnpm 10.34.10, TypeScript 6.0.3 (7.x drops the compiler API that Next's build check uses), Remotion 4.0.551 through the pnpm catalog.
  - Convention: package tests live in packages/*/tests per SPEC.md §3. `vitest run tests/x.test.ts` matches them from the root. `*.live.test.*` files run only when named in the command.
  - Schema/env changes: none.
- [x] **0.2 Local environment.** Create .env.example, apps/web/{open-next.config.ts,wrangler.jsonc}, W/lib/env.ts, M/env.mjs, scripts/doctor.mjs, docs/local.md. Validate per-process settings at startup. Document test Neon, R2 and vendor credential provisioning, local CA, Node, pnpm, FFmpeg and WSL prerequisites. DoD — `node scripts/doctor.mjs` reports versions, writable temp path and missing settings without printing secrets.
  - Files: all files named above, plus apps/web/src/instrumentation.ts (runs web validation at startup), apps/web/next.config.ts (loads root .env.local, fixes the workspace root), tests/env.test.ts, package.json, apps/web/package.json, pnpm-lock.yaml. Removed the worker placeholder src/index.mjs.
  - Env added: APP_ORIGIN (web, required), FFMPEG_PATH and FFPROBE_PATH (worker, optional). docs/local.md fixes the names of later settings.
  - Per the CLAUDE.md override, no local CA is documented and HTTPS is required for APP_ORIGIN only in production.
  - Manual check: run `node scripts/doctor.mjs` in PowerShell. Its Windows pnpm and WSL lookups were not run on Windows.
- [x] **0.3 Source contracts.** Create E/{schema,index}.ts. Define strict EDL, analysis, transcript and operation schemas including manual cuts and timing provenance. DoD — `pnpm exec vitest run tests/schema.test.ts` rejects extra keys, bad bounds, duplicate IDs and guessed timestamps, preserves omitted style fields.
  - Files: packages/edl/src/{schema,index}.ts, packages/edl/tests/schema.test.ts.
  - Schema notes: AnalysisSchema is {sourceDurationMs, silences}. TranscriptInputWordSchema is the only contract with nullable times. TranscriptSchema holds repaired words with IDs. EdlV1 also rejects duplicate IDs, overlapping words or keeps, times past the source and dangling anchors. Word ID lists are capped at 2000 per operation.
  - Raw vendor JSON is not part of TranscriptSchema. Store it separately in projects.transcriptRawJson.
  - Env changes: none.
- [x] **0.4 Timestamp repair.** Create E/normalize.ts. DoD — `pnpm exec vitest run tests/normalize.test.ts` covers overlapping measured words, one-sided nulls, odd gaps, leading/trailing runs, all-null failure, empty input and null confidence.
  - Files: packages/edl/src/normalize.ts, packages/edl/src/index.ts, packages/edl/tests/normalize.test.ts.
  - normalizeWords(words, sourceDurationMs) returns {ok, words} or {ok: false, error: {code, wordIndex, message}}. Codes: invalid_input, no_timing, contradictory_anchors, insufficient_time. It assigns IDs w_0001 onward by position.
  - For 1.10 and 1.11: adapters must clamp a last word that ends a few ms past the measured duration. The repair step rejects times outside the source.
  - Schema/env changes: none.
- [x] **0.5 Frame schedule.** Create E/timeline.ts. DoD — `pnpm exec vitest run tests/timeline.test.ts` checks start, exclusive end, EOF, removed time, subframe gaps, reverse lookup and 100 joins against explicit source frame IDs.
  - Files: packages/edl/src/timeline.ts, packages/edl/src/index.ts, packages/edl/tests/timeline.test.ts.
  - buildSchedule(keepSegments) returns {ranges, durationInFrames}. Each range lists the exact keeps inside it, which 2.1 needs to silence cuts too short to remove a frame.
  - For 2.x: use mapOutputFrameToSourceFrame for exact seeks. mapOutputFrameToSourceMs returns whole milliseconds, so it can be one frame early when a keep ends within 1 ms of a frame start.
  - Schema/env changes: none.
- [x] **0.6 Initial compile.** Create E/compiler.ts. DoD — `pnpm exec vitest run tests/compiler.test.ts` checks the §7.3 um fixture, uh overlapping silence, 150 ms detection and adjustable filtering, protected interpolations, initial hook, empty and all-silent media.
  - Files: packages/edl/src/compiler.ts, packages/edl/src/{index,schema}.ts (adds the DEFAULT_PADDING_MS constant), packages/edl/tests/compiler.test.ts.
  - compileInitialEdl(words, analysis) builds v1. deriveKeepSegments(inputs) is the one §7.3 implementation and is shared with the reducer.
  - Interpretations of §7.3: padding does not apply at the source edges and stops at a deleted filler, so no sliver of silence remains beside it. If silence alone would erase the source, silences are ignored on every recompute, so an all-silent clip stays playable. Vendor words over 64 characters are shortened for captions. Raw evidence is unchanged.
  - Schema/env changes: none.
- [x] **0.7 Patch reducer.** Create E/patcher.ts and update E/index.ts. DoD — `pnpm exec vitest run tests/patcher.test.ts` exercises every op, rejects invalid wordId and nested anchors atomically, preserves manual edits across recompile, restores cuts and rejects zero frames.
  - Files: packages/edl/src/patcher.ts, packages/edl/src/index.ts, packages/edl/tests/patcher.test.ts.
  - Signature: applyPatch(edl, patch, analysis, requestId) returns {ok, edl} or {ok: false, error: {code, operationIndex, reference, message}}. SPEC.md shows three arguments, but §4 also derives added IDs from the request ID, so it is a fourth argument supplied by the route. Routes log error.reference.
  - Added IDs are overlay_{requestId}_{index} and sfx_{requestId}_{index}.
  - Keeps are recomputed once, and only when a patch deletes or restores words or segments or changes the threshold. Other edits leave them unchanged.
  - Schema/env changes: none.
  - Layer 0 offline tickets are complete. 0.8 waits for review and R2 credentials.
- [x] **0.8 Storage gate.** Create infra/r2/{cors.json,lifecycle.json}, W/lib/r2.ts and docs/storage.md. Add typed R2 settings to W/lib/env.ts and .env.example. Apply policies to test bucket. DoD — `pnpm exec vitest run tests/r2.live.test.ts` proves PUT, preflight, size/type mismatch rejection, denied origin, HEAD, 206 and the expiry rule on raw and derived inputs. Block direct upload if exact size cannot be enforced.
  - Status: the user ran the DoD command on the real bucket on 2026-12-23 and all 11 tests passed. R2 rejects a wrong size, a wrong type and a chunked body, so 1.6 can use direct presigned PUT.
  - Live test usage: the account is on R2's free plan. Do not run tests/r2.live.test.ts routinely. See docs/storage.md for when it is needed, and ask the user first.
  - Changed by request: a Node/fetch check replaces the Playwright setup. playwright.config.ts and tests/fixtures/origin.html are not created here, so ticket 1.14 or the first Playwright ticket must add the config. A real browser upload is first tested in 1.14.
  - Files: those named above, plus apps/web/package.json, pnpm-lock.yaml (aws4fetch 1.0.20), scripts/doctor.mjs, docs/local.md, tests/{env,r2,r2.live}.test.ts, and SPEC.md §6.2 (CORS origin is http://localhost:3000).
  - Env added, all required by the web app: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
  - Convention: worker-made inputs go under derived/, which expires with raw/. Exports must use another prefix.
  - Also fixed: the 0.2 doctor test no longer fails on an unsupported Node version, where the doctor correctly exits with code 1.

## Layer 1 · Identity, uploads and ingest

- [x] **1.1 Data model.** Create apps/web/drizzle.config.ts, W/db/{client.ts,schema.ts,migrations/0000_core.sql}. Include SPEC.md §5 including the inactive ledger. Add DATABASE_URL to W/lib/env.ts and .env.example. DoD — `pnpm exec vitest run tests/db.live.test.ts` applies migration to empty Neon branch and rejects duplicate revisions, cross-project heads and owner mismatches.
  - Status: the DoD command passed on the Neon test branch on 2026-12-23, 14 of 14. The migration is applied there. It keeps no rows. Like the R2 check, ask the user before running it, and only after a migration changes.
  - Files: those named above, plus apps/web/src/db/migrations/meta/{_journal,0000_snapshot}.json, apps/web/tests/{constraints,db.test,db.live.test}.ts, apps/web/{package.json,tsconfig.json}, pnpm-lock.yaml, scripts/doctor.mjs, docs/local.md, tests/env.test.ts.
  - Added: drizzle-orm 0.45.4, @neondatabase/serverless 1.2.2, and for development drizzle-kit 0.31.11 and @electric-sql/pglite 0.6.4.
  - Convention: database tests live in apps/web/tests, where Drizzle resolves. db.test.ts runs the same constraint checks offline on PGlite, as part of pnpm test. Put new constraint checks in constraints.ts so both use them.
  - Schema: 9 tables per SPEC.md §5. Fixed-value columns are text with CHECK constraints. Foreign keys never cascade, so deleting a project must first clear its head and children. Never edit 0000_core.sql now that it is applied. Later migrations come from db:generate, or drizzle-kit generate --custom for functions.
  - Migrations apply over a short WebSocket so each run is atomic. The app itself uses only the HTTP driver, through getDb().
  - Env added, required by the web app: DATABASE_URL.
- [x] **1.2 Access boundary.** Create W/lib/{auth,cookies,origin}.ts and W/app/.well-known/jwks.json/route.ts. Add issuer, audience, origin, active kid and signing/verification keys to W/lib/env.ts and .env.example. DoD — `pnpm exec vitest run tests/access.test.ts` checks required claims, pinned ES256, rotation overlap, private key exclusion, cookie flags and missing/null/foreign Origin.
  - Files: those named above, plus W/lib/http.ts, scripts/auth-keys.mjs, apps/web/tests/{access.test,fixtures}.ts, tests/env.test.ts, vitest.config.ts (the @/ alias), apps/web/{package.json,tsconfig.json}, pnpm-lock.yaml (jose 6.3.1), docs/local.md.
  - Routes: wrap handlers in respond(), which turns an HttpError into JSON {error: code}. State-changing routes call requireOrigin first. Protected routes call requireAuth(request, env).
  - Cookies: rc_access on /, rc_refresh on /api/auth. Secure only in production, per CLAUDE.md. Add new cookies to the PATHS table so clearing always matches.
  - Env added, required by the web app: JWT_ISSUER, JWT_AUDIENCE, JWT_ACTIVE_KID, JWT_PRIVATE_KEY, JWT_PUBLIC_KEYS. `node scripts/auth-keys.mjs` creates them. docs/local.md has the rotation steps.
  - Trap: TypeScript's ** skips dot folders, so tsconfig names src/app/.well-known explicitly.
- [x] **1.3 Session rotation.** Create W/db/migrations/0001_rotate.sql, W/lib/refresh.ts, A/auth/{refresh,logout}/route.ts and W/lib/session-client.ts. DoD — `pnpm exec vitest run tests/refresh.live.test.ts` races two requests, confirms one successor then committed family revocation, tests independent families, absolute expiry, tab serialization and logout.
  - Status: the DoD command passed on the Neon test branch on 2026-12-23, 9 of 9, and the 1.1 check passed again, 14 of 14. Migration 0001 is applied there.
  - Files: those named above, plus W/db/migrations/meta/_journal.json and 0001_snapshot.json, apps/web/tests/{sessions,pglite,neon,refresh.test,refresh.live.test,db.live.test}.ts.
  - Schema: functions rotate_refresh_token(hash, new_hash) and revoke_refresh_family(hash). Both take a transaction lock on familyId, then read again. No table changes.
  - refresh.test.ts runs the same checks offline on PGlite, which has one connection. Only the live test proves the locking, so run it once when either function changes, after asking the user.
  - Run live database tests with --no-file-parallelism when naming more than one, because each applies the migrations.
  - Browser code must use sessionClient() for refresh, logout and API calls. A second refresh path would bypass the tab lock and could end sessions.
  - Env changes: none.
- [x] **1.4 Google login.** Create W/lib/{google,rate-limit}.ts, A/auth/google/{route.ts,callback/route.ts}, W/app/(auth)/login/page.tsx and W/app/dashboard/page.tsx. Add Google client settings and cookie encryption secret to W/lib/env.ts and .env.example. DoD — `pnpm exec vitest run tests/google.test.ts` rejects reused state, wrong verifier/nonce, invalid issuer/audience, email collisions and anonymous dashboard requests. Manually sign in and out on local HTTPS.
  - Status: 22 of 22 DoD tests pass, and on 2026-12-23 the user signed in and out with a real Google account on http://localhost:3000 (CLAUDE.md replaces local HTTPS).
  - Files: those named above, plus W/lib/{page-auth,cookies,refresh}.ts, W/app/(auth)/login/ResumeSession.tsx, W/app/dashboard/SignOut.tsx, apps/web/tests/{google.test,access.test,fixtures,sessions}.ts, tests/env.test.ts, scripts/{auth-keys,doctor}.mjs, docs/local.md.
  - Limits per address and ten minutes: 30 login starts, 300 refreshes. For later routes: takeToken(db, bucket, limit). The address comes only from cf-connecting-ip, so any host other than Cloudflare needs its own trusted source.
  - Pages: server pages call getPageUserId() and redirect to /login?resume, which renews the session if the refresh cookie is still valid. The dashboard is a placeholder until 1.6.
  - Schema changes: none. Env added, required by the web app: AUTH_COOKIE_SECRET (created by scripts/auth-keys.mjs), GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
- [ ] **1.5 Password boundary.** Create A/auth/{register,login}/route.ts, W/lib/password.ts and W/app/(auth)/signup/page.tsx. Edit login page, W/lib/env.ts and .env.example for default-off paid setting. DoD — `pnpm exec vitest run tests/password.test.ts` proves Free never invokes a KDF, paid fixture verifies salted hashes, throttles failures and issues identical cookies. Keep disabled until paid CPU measurement passes.
- [x] **1.6 Upload API.** Create A/uploads/presign/route.ts, W/db/projects.ts and W/app/dashboard/Upload.tsx. Edit dashboard page. DoD — `pnpm exec vitest run tests/upload.test.ts` checks UUID keys, exact byte ceiling, bad extensions, owner scope, Origin, expired signatures and upload failure recovery.
  - Status: 22 of 22 DoD tests pass. The dashboard was checked in a browser with a simulated transfer. On 2026-12-23 the user uploaded a real video from the browser to the R2 test bucket.
  - Files: those named above, plus W/lib/{uploads,upload-rules,upload-client,http}.ts, apps/web/tests/{upload,google}.test.ts.
  - POST /api/uploads/presign takes {filename, contentLength, projectId?} and returns {projectId, uploadUrl, contentType}. The PUT must send exactly that contentType. A retry passes projectId and gets a new URL for the same project and key. Any mismatch is 404. Limit: 30 per user and ten minutes.
  - The 60-second check in the browser is a convenience only. Files whose duration it cannot read still upload, so 1.8 must enforce it.
  - For 1.13: a project stays "uploading" after its PUT succeeds, because only a HEAD can prove the file arrived. A URL stays valid for ten minutes, so the object can still be replaced until then. Bind ingest to the ETag. Abandoned uploads leave a project row and need a cleanup or delete action.
  - Every query in W/db/projects.ts filters by userId. Validate JSON bodies with readJson.
  - Schema/env changes: none.
- [x] **1.7 Signed local transport.** Create W/lib/{worker,webhook,telemetry}.ts, M/{local-server,transport}.mjs, scripts/dev.mjs. Edit root package.json, both env modules and .env.example for origins, deadlines and independent MAC keys. DoD — `pnpm exec vitest run tests/transport.test.ts` starts loopback handler, verifies 202, rejects stale or modified payloads before DB access and denies unapproved callbacks. Run `pnpm dev` in PowerShell from a path containing spaces.
  - Status: 18 of 18 DoD tests pass. `pnpm dev` was run in PowerShell from a path with a space: both processes started, and ending one stopped the other. Ctrl+C was not automated.
  - Files: those named above, plus apps/web/tests/{transport.test,telemetry.test,fixtures,access.test,google.test}.ts, tests/env.test.ts, scripts/auth-keys.mjs, docs/local.md, W/lib/google.ts (redirect: "manual", because Workers do not support "error").
  - Format: HMAC-SHA256 over "reelchemy-v1", timestamp, method, path and job ID, one per line, then the exact body. Headers: x-worker-job, x-worker-timestamp, x-worker-signature. Five minutes of clock skew. W/lib/webhook.ts and M/transport.mjs both implement it, so change them together.
  - Web: dispatchJob(env, {kind, jobId, deadline, input}) throws DispatchError with a code for telemetry. Webhook routes call readWorkerEvent(request, env, schema) before any query. recordPipelineRun keeps the first result per stage and attempt.
  - Worker: pass handlers to createWorkerServer in local-server.mjs. A handler gets (job, {signal, send}) and must send its own success or failure event. Until 1.12 the worker answers 501.
  - A worker remembers accepted messages only while it runs. Webhooks must therefore still accept duplicate events safely.
  - For 1.8: allowlist the storage host before downloading job URLs, and give FFmpeg a minimal environment, because the worker process holds every value from .env.local.
  - Schema changes: none. Env added: WORKER_DISPATCH_KEY and WORKER_CALLBACK_KEY (web and worker), WORKER_ORIGIN and INGEST_DEADLINE_SECONDS (web), WORKER_PORT and APP_ORIGIN (worker).
- [x] **1.8 Media safety.** Create M/{probe,process,download}.mjs and tests/fixtures/media.mjs. DoD — `pnpm exec vitest run tests/probe.test.ts` checks actual bytes, ETag race, malformed streams, missing audio, 60/61/65/66 s, misleading metadata, shell metacharacters, timeout and temp cleanup before STT.
  - Status: the DoD tests pass on Windows with FFmpeg 9.1. `pnpm test` now needs FFmpeg and FFprobe on PATH, or FFMPEG_PATH and FFPROBE_PATH set in the shell.
  - Files: those named above, plus M/env.mjs, tests/{probe,env}.test.ts, apps/web/tests/transport.test.ts, docs/local.md.
  - For 1.12, in this order: withJobDirectory(work), downloadSource(source, file, {allowedPrefix: rawStoragePrefix(env), signal}), then probeMedia(env, file, {signal}). Errors are ProcessError, DownloadError or MediaError, each with a code. Only a MediaError means the file itself is bad. The download URL must be signed with if-match.
  - Duration comes from decoded frames, so false metadata has no effect. Audio ending up to 100 ms after the picture is codec padding and is not counted, so 1.9 must trim it. The limit is exactly 60000 ms, so a phone clip of 60.03 s is refused.
  - Limits: 4K in either orientation and 14400 frames. Decoding stops at 66 s or 180 s of work. FFmpeg may open only local MP4, MOV and WebM files (SAFE_INPUT), and runs without the worker's secrets. Use SAFE_INPUT and runProcess in 1.9 too.
  - Schema changes: none. Env changed: the worker now requires R2_ACCOUNT_ID and R2_BUCKET, to know which storage address is allowed. It has no R2 keys.
- [x] **1.9 Canonical media.** Create M/{master,analysis}.mjs. DoD — `pnpm exec vitest run tests/media.test.ts` verifies rotated MOV, VFR WebM and delayed audio produce aligned CFR master, PCM sidecar, WAV, short pauses and trailing silence.
  - Status: the DoD tests pass on Windows with FFmpeg 9.1.
  - Files: M/{master,analysis}.mjs, tests/media.test.ts, tests/fixtures/media.mjs. Fixed along the way: M/probe.mjs ignored sound that went on after the picture, and M/local-server.mjs could reset the connection instead of answering 413.
  - For 1.12: createMaster(env, file, info, directory, {signal}) returns {masterFile, audioFile, speechFile, frames}. Then analyzeAudio(env, audioFile, durationMs, {signal}) returns the Analysis to store. Send speechFile to STT.
  - All three files start together and last exactly durationMs. The master has ceil(durationMs * 30 / 1000) frames, the same rounding as buildSchedule. audio.wav has 48 stereo samples per ms, about 11.5 MB for 60 s. speech.wav is 16 kHz mono.
  - The master has no sound, so the player and the export must both use audio.wav. It has a keyframe every 15 frames and no B-frames. Large pictures shrink until they just cover 1080x1920, so a landscape clip stays wide and 2.2 decides how to crop it.
  - Known gap: HDR phone video is converted without tone mapping, so its colors can look flat. Check this with a real HDR clip in 1.14.
  - FFmpeg trap: -frames:v also ends the other streams of the same output. Limit frames with a trim filter, or use separate outputs as createMaster does.
  - Schema/env changes: none.
- [x] **1.10 Deepgram adapter.** Create M/stt/{index,deepgram}.mjs and tests/fixtures/deepgram.json. Edit M/env.mjs and .env.example for provider and Deepgram key. DoD — `pnpm exec vitest run tests/deepgram.test.ts` verifies Nova-3 flags, one alternative, punctuation, filler classification, stable IDs and malformed response handling.
  - Status: the DoD tests pass offline. tests/fixtures/deepgram.json is a hand-written sample in the documented format, not a recorded answer. The first real call is in 1.14 and uses credit, so ask the user first.
  - Files: those named above, plus M/stt/provider.mjs (contract, SttError, requestJson, toTimes), tests/deepgram.test.ts, tests/env.test.ts, scripts/doctor.mjs, docs/local.md.
  - transcribe(env, provider, {wav, durationMs, mode, signal, jobId}) returns {transcript, raw}. The words are already repaired and have IDs. Store raw in transcriptRawJson and never return it to a browser. Failures are SttError with a code.
  - Calls are never retried automatically, because a failed call may already be billed.
  - Words up to 250 ms past the measured end are trimmed. Later ones make the answer invalid.
  - For 1.11: write M/stt/sarvam.mjs as an SttProvider, add it to PROVIDERS in index.mjs, and use requestJson and toTimes. Map the stored mode "default" to "transcribe" there.
  - Deepgram documents filler words for English only.
  - Schema changes: none. Env added: DEEPGRAM_API_KEY (worker, optional). There is no provider setting, because projects.sttProvider already names the provider for each job. Without a key the job fails with not_configured.
- [x] **1.11 Sarvam adapter.** Create M/stt/{sarvam,batch}.mjs and tests/fixtures/sarvam.json. Edit M/stt/index.mjs, M/env.mjs and .env.example for Sarvam key/mode. DoD — `pnpm exec vitest run tests/sarvam.test.ts` checks 30 s REST, longer Batch, job reuse, polling timeout, null repair, no double offsets and invalid modes.
  - Status: the DoD tests pass offline. Request and answer formats come from Sarvam's published API description and official client, read on 2026-12-23. tests/fixtures/sarvam.json is a hand-written sample. The first real call is in 1.14 and uses credit, so ask the user first.
  - Files: those named above, plus M/stt/{provider,deepgram}.mjs (shared requestText and isFiller), tests/{sarvam,env}.test.ts, docs/local.md.
  - Clips up to 30000 ms use one REST call. Longer ones use one Batch job, and its ID becomes providerRequestId.
  - For 1.12: transcribe also takes batchId and onBatchId. onBatchId must send the ID to the web app and resolve only once it is saved, because the paid job starts right after it. If it throws, the job never starts.
  - For 1.13: store that ID in projects.providerJobId and pass it back as batchId on a retry. A failed or unknown job is replaced by a new one. A finished job with an unusable result is read again, not replaced, so clear the ID to force a new, paid job. Also clear it if the source file, provider or mode changes.
  - Polling waits 2 s at first, grows to 15 s and gives up after 10 minutes. The 15 minute ingest deadline must also cover download and conversion, so keep it longer than that.
  - Only status checks are repeated after a passing error. Every other call is made once.
  - The language is detected automatically. Sarvam gives no word confidence. Only its verbatim mode is documented to keep filler words, so the default mode may leave none to remove. The mode "translate" is refused because it has no word times.
  - Check in 1.14: that the "Accepted" state means "not started", and that the upload to Sarvam's storage accepts our headers. The documentation does not state either.
  - Schema changes: none. Env added: SARVAM_API_KEY (worker, optional). The mode comes from projects.sttMode, so it has no setting.
- [x] **1.12 Worker orchestration.** Create M/ingest.mjs and edit M/local-server.mjs. DoD — `pnpm exec vitest run tests/ingest-worker.test.ts` verifies probe before billing, adapter-only calls, immutable output keys, batch ID callback, signed success/error and cleanup on abort.
  - Status: the DoD tests pass on Windows with FFmpeg 9.1. They run whole jobs through the real worker server with stand-ins for R2, the speech providers and the web app.
  - Files: M/ingest.mjs, M/upload.mjs (new, writes results to R2), M/local-server.mjs, tests/ingest-worker.test.ts, docs/storage.md.
  - Order: download, probe, master, analysis, store both files, then transcribe. Nothing is billed until everything free has worked.
  - For 1.13, dispatchJob input: {projectId, source: {url, etag, bytes}, outputs: {masterUrl, audioUrl}, stt: {provider, mode, batchId}}. batchId is projects.providerJobId or null. The source URL must be signed with if-match, for raw/{userId}/{projectId}.{ext}.
  - For 1.13, output URLs: sign a PUT for derived/{projectId}/{jobId}/master.mp4 (video/mp4) and audio.wav (audio/wav), each with the headers content-type and "if-none-match": "*". The size is not known yet, so it cannot be signed. The URLs must outlive the ingest deadline. The webhook must compute both keys itself and compare them with the event.
  - For 1.13, events: {type: "batch", batchId}, {type: "succeeded", latencyMs, durationMs, frames, playbackKey, audioKey, analysis, transcript, transcriptRaw} and {type: "failed", latencyMs, errorCode}. All include jobId. The first succeeded or failed is final, because a failed event can follow a succeeded one whose answer got lost.
  - Answer a batch event with 2xx only after providerJobId is saved. Any other answer stops the job before it is billed.
  - errorCode is a prefix plus the code of the failing step: media_, download_, process_, upload_, stt_ or ingest_. Only media_ means the user must choose another file.
  - Check in 1.14: that real R2 accepts the signed if-none-match PUT. Cloudflare documents it, but tests/r2.live.test.ts does not cover it.
  - Known gap: the worker has no limit on jobs running at once.
  - Schema/env changes: none.
- [x] **1.13 Ingest lifecycle.** Create A/projects/[id]/{ingest/route.ts,route.ts}, A/webhooks/worker/ingest/route.ts and W/db/migrations/0002_ingest.sql. Edit W/db/projects.ts and dashboard Upload.tsx. DoD — `pnpm exec vitest run tests/ingest-db.live.test.ts` proves owner-only dispatch, single v1 and terminal run on duplicate callback, stale attempt rejection, timeout, 410 expiry and renewable playback URLs.
  - Status: the DoD test passed on the Neon test branch on 2026-12-23 (8 of 8), which also applied migration 0002 there. The same checks run offline in ingest-db.test.ts.
  - Files: those named above, plus W/lib/{ingest,project-view,ingest-client,upload-client}.ts, W/app/dashboard/{ProjectStatus,page}.tsx, W/db/migrations/meta/{_journal,0002_snapshot}.json, apps/web/tests/{ingest,ingest-db.test,ingest-db.live.test,upload.test}.ts, docs/local.md.
  - Flow: after the upload the browser calls POST /api/projects/[id]/ingest, then the dashboard reads GET /api/projects/[id] every 3 s. That read also fails an attempt whose deadline has passed.
  - Database: fail_ingest and complete_ingest lock the project row, so the first ending of an attempt wins. Version 1, the evidence, the ready status and the pipeline run are saved together or not at all.
  - Webhook answers: 200 recorded or duplicate, 409 for an attempt that is over, 400 for a result that does not fit the project.
  - projects.errorMessage holds a code, not a sentence. W/lib/ingest-client.ts turns codes into messages. Add new codes there.
  - The ingest body may be {} or {sttProvider, sttMode}. The choice is stored. There is no control for it in the dashboard, so 1.14 must send it by API or add one.
  - Files expire 7 days after the upload. GET then answers 410 for a ready project. 4.x must decide whether finished exports stay available after that.
  - For 2.x: GET returns current {versionId, edl}, versions, media {masterUrl, audioUrl, expiresAt} and latestRender. Read it again to renew the URLs. ProjectView in W/lib/project-view.ts is its type. It does not include the silences.
  - Schema changes: 0002_ingest.sql adds two functions and no columns. Env changes: none.
- [x] **1.14 End-to-end ingest.** Create tests/fixtures/speech.md and update docs/local.md with consented fixture paths. DoD — `pnpm exec playwright test tests/ingest.live.spec.ts` uploads a 45 s MP4 through each provider, checks ready status, timed captions, stored analysis and one run per job. Confirm second account cannot access either project.

  - Status: passed live on 2026-12-23 with real Neon, R2, Deepgram (Nova-3) and Sarvam (Batch, verbatim). The two providers passed in separate runs. In the first run a bug in Upload.tsx cancelled the second upload before Sarvam was called. After the fix only the Sarvam half was run again. Ask the user before any further live run.
  - Fixed: Upload.tsx ignored a file chosen before the page had loaded, and in development could cancel one chosen just after. An offline test covers both.
  - Confirmed live: R2 accepts the signed if-none-match PUT, and Sarvam's storage accepts our upload headers. Not confirmed: that Sarvam's "Accepted" state means "not started", which matters only when a retry continues a batch.
  - Files: tests/ingest.live.spec.ts, playwright.config.ts (live), playwright.offline.config.ts, tests/fixtures/{speech.md,speech.mjs,make-speech.mjs,stand-in.mjs,offline-fetch.mjs}, apps/web/tests/{drizzle,ingest-db.test}.ts, W/app/dashboard/Upload.tsx, W/lib/ingest-client.ts (message for a missing FFmpeg), .gitignore, docs/local.md.
  - Run it for free with `pnpm exec playwright test -c playwright.offline.config.ts`. Do this after changes to upload, ingest or the dashboard.
  - The clip is made with a Windows voice by make-speech.mjs and is not in git. A real voice, a real phone clip and HDR are not covered by it.
  - The test creates its own two users and session cookies, so no second Google account is needed. Google sign-in itself is not covered.
  - The dashboard has no control for the speech provider or mode. The test changes the request instead, so users always get Deepgram for now.
  - Schema/env changes: none.

## Layer 2 · Shared composition and manual studio

- [x] **2.1 PCM joins.** Create R/{splice,audio-track}.ts. DoD — `pnpm exec vitest run tests/splice.test.ts` compares PCM endpoints, excluded samples, very short spans, constant tone and exact 1600 samples/frame with no cumulative loss.
  - Status: the DoD tests pass. Also tried once on a real ingest audio.wav: FFmpeg decodes the result to identical samples. Nobody has listened to it yet. That happens in 2.5 and 4.4.
  - Files: packages/remotion/src/{splice,audio-track,index}.ts, packages/remotion/tests/splice.test.ts.
  - buildAudioTrack(sourceWav, keepSegments) turns the ingest audio.wav into one WAV that starts at output frame 0. Use it as the only soundtrack, in the browser and the worker. It depends only on keepSegments, so rebuild it only when they change.
  - Each join fades to zero for 5 ms on both sides. The start and end of the whole output are not faded, as SPEC.md §7.4 asks for internal joins only. A cut too short to remove a frame is still silenced.
  - For 2.5: it runs on the main thread. A minute of stereo makes about 11 MB, so keep one blob URL and revoke the previous one.
  - Schema/env changes: none.
- [x] **2.2 Shared video.** Create R/{Root.tsx,TalkingHeadComp.tsx,entry.ts,index.ts}. DoD — `pnpm exec vitest run tests/composition.test.ts` checks metadata, muted source ranges, one continuous soundtrack and cut-prefix positions against timeline fixtures.
  - Status: the DoD tests pass. Also tried once in the real Player in Chrome with a frame-numbered clip, tall and wide: 33 settled seeks around every cut each showed the exact frame. No whole export has been rendered yet, because that needs @remotion/bundler (Layer 4). Remotion's export frame reader alone returned the right frame for all 300 frames tried.
  - Files: packages/remotion/src/{TalkingHeadComp.tsx,Root.tsx,entry.ts,index.ts}, packages/remotion/tests/composition.test.ts, and packages/remotion/package.json.
  - TalkingHeadComp takes {edl, videoUrl, audioUrl}. audioUrl is the WAV from buildAudioTrack for the same edl. getVideoMetadata(edl) gives the Player its length, fps and size.
  - Node cannot load .tsx, so the worker must import "@reelchemy/remotion/audio-track", not the package root. The bundle entry is "@reelchemy/remotion/entry" and the composition id is TalkingHead.
  - The picture is cropped evenly to fill 9:16, so a wide clip keeps only its middle third. There is no control to move the crop.
  - Each part aims 0.01 frame inside its first source frame. Chrome rounds a seek down to the microsecond, and exact starts showed the previous, sometimes removed, frame.
  - The video uses durationInFrames, because Remotion now marks trimAfter (named in SPEC.md §7.4) as deprecated. The played range is the same.
  - For 2.5: in uninterrupted local playback the picture ran up to 3 or 4 frames ahead of the playhead in some runs, and 0 to 1 in others. The sound stayed within 4. Not measured with a cold or slow network.
  - Schema/env changes: none.
- [x] **2.3 Captions.** Create R/captions/{BoldPop,HighlightBox,MinimalClean,CaptionLayer}.tsx and edit R/TalkingHeadComp.tsx. DoD — `pnpm exec vitest run tests/captions.test.tsx` verifies breaks at cuts, emphasis, color, word boundaries and all presets on mixed-script text.
  - Status: the DoD tests pass. Also drawn once in Chrome in all three presets with English, Hindi, Tamil and Telugu words.
  - Files: those named above, plus R/captions/pages.ts (grouping, no React), R/fonts.ts, R/index.ts, E/timeline.ts (placeWord), packages/edl/tests/timeline.test.ts, packages/remotion/package.json, apps/web/package.json, pnpm-workspace.yaml and pnpm-lock.yaml (@types/react-dom moved to the catalog).
  - placeWord(schedule, word) gives a word's output frames, or null if it is deleted or cut. Titles, cues and the transcript must use it too.
  - A page stays up to half a second after its last word, but never past the next page or a cut.
  - No font is bundled. Captions use the fonts of the machine that draws them, so the browser and the export can differ. 4.5 must install Inter and Noto fonts in the container, or a later ticket must bundle one font for both.
  - Schema/env changes: none.
- [x] **2.4 Overlays and cues.** Create R/{overlays/TitleCard.tsx,Cues.tsx}, packages/remotion/public/sfx/{whoosh.wav,pop.wav,ding.wav,thud.wav,LICENSE.md} and scripts/sync-assets.mjs. Edit root package.json and R/TalkingHeadComp.tsx. DoD — `pnpm exec vitest run tests/cues.test.tsx` checks identical asset bytes, deleted/restored anchors, gain and EOF clipping.
  - Status: the DoD tests pass. Nobody has listened to the four sounds yet.
  - Files: those named above, plus scripts/{make-sfx,dev}.mjs, apps/web/package.json (build copies the sounds first), .gitignore, packages/remotion/{package.json,tsconfig.json,tests/tsconfig.json} (only the tests get Node types), pnpm-lock.yaml.
  - The sounds are made by scripts/make-sfx.mjs from math, so no one else holds rights to them.
  - The originals are in packages/remotion/public/sfx. apps/web/public/sfx is a copy that git ignores. For 4.1: bundle with packages/remotion/public as the public folder.
  - Fixed a bug from 2.1: decodeWav read the file header as sound when given a Node Buffer, as the export worker will do. Browsers were not affected.
  - For 2.5: the Player needs a shared audio tag for the soundtrack and each of up to 12 sounds, so numberOfSharedAudioTags must be at least 13.
  - Schema/env changes: none.
- [ ] **2.5 Player.** Create W/app/editor/[id]/{page,Studio,Preview}.tsx. DoD — `pnpm exec playwright test tests/player.spec.ts` checks cold and warm playback, repeated seeks within one settled frame, token/URL renewal at same playhead and stale audio URL cleanup.
- [ ] **2.6 Version store.** Create W/db/{versions.ts,migrations/0003_versions.sql} and A/projects/[id]/edl/{manual,undo,redo}/route.ts. DoD — `pnpm exec vitest run tests/history.live.test.ts` proves atomic append, duplicate request replay, stale 409, owner isolation, multi-undo/redo and branch invalidation.
- [ ] **2.7 Manual controls.** Create W/app/editor/[id]/{Transcript,Controls,History}.tsx and edit Studio.tsx. DoD — `pnpm exec playwright test tests/manual.spec.ts` changes text, filler, emphasis, segment, preset, colors and threshold, reloads, restores through history and resolves a stale edit with one canonical EDL.

## Layer 3 · Prompt edits

- [ ] **3.1 Hosted router.** Create W/lib/llm/{types,index,api-provider}.ts. Edit W/lib/env.ts and .env.example for provider, model and API keys. DoD — `pnpm exec vitest run tests/api-provider.test.ts` inspects Google, OpenRouter, Cerebras, Groq and Sarvam wire fixtures including legacy v1 chat URL, reasoning disabled, output budget, usage, timeout and truncation.
- [ ] **3.2 Local adapter.** Create workers/media-worker/dev/{local-cli,cli-server}.mjs and W/lib/llm/local-client.ts. Edit scripts/dev.mjs, W/lib/llm/index.ts, M/env.mjs and .env.example for dev guards, executable allowlist and loopback authentication. DoD — `pnpm exec vitest run tests/cli.test.ts` exercises both negative guards, Windows argv, literal hostile prompts, disabled tools, timeout and no production fallback.
- [ ] **3.3 Patch service.** Create W/lib/llm/patch.ts and A/projects/[id]/edl/prompt/route.ts. Edit W/db/versions.ts and W/lib/telemetry.ts. DoD — `pnpm exec vitest run tests/prompt.test.ts` rejects >500 chars, throttles per user, limits repair to one, rejects invented IDs and stale heads, records success/failure usage without partial writes.
- [ ] **3.4 Tracing and chat.** Create W/lib/llm/tracing.ts and W/app/editor/[id]/Chat.tsx. Edit Studio.tsx, W/lib/llm/patch.ts, W/lib/env.ts and .env.example for Langfuse. DoD — `pnpm exec playwright test tests/chat.spec.ts` shows summary and preview from saved EDL, undoes edit, handles trace outage and asserts redacted spans with retry totals.
- [ ] **3.5 Runtime gate.** Create scripts/check-bundle.mjs and update docs/local.md. DoD — `pnpm exec vitest run tests/runtime.live.test.ts` on WSL/Linux builds OpenNext, scans for CLI/media imports, starts workerd preview and exercises authenticated mocked-worker flow plus a live sarvam-105b patch. Record CPU measurements where available. Local timings alone cannot certify Free.

## Layer 4 · Frozen export

- [ ] **4.1 Local renderer.** Create M/render.mjs and workers/media-worker/scripts/bundle.mjs. Edit M/local-server.mjs and workers/media-worker/package.json. DoD — `pnpm exec vitest run tests/render.test.ts` uses prebundled composition and frozen inputs, probes 1080×1920 H.264/AAC at 30 fps, checks exact frame count, upload failure and cleanup.
- [ ] **4.2 Render lifecycle.** Create W/db/{renders.ts,migrations/0004_render.sql}, A/projects/[id]/render/{route.ts,[jobId]/route.ts} and A/webhooks/worker/render/route.ts. Edit W/lib/worker.ts. DoD — `pnpm exec vitest run tests/render-db.live.test.ts` checks ownership, frozen revision, idempotent dispatch, monotone progress, timeout, single terminal run and signed attachment only after completion.
- [ ] **4.3 Export UI.** Create W/app/editor/[id]/Export.tsx and edit Studio.tsx. DoD — `pnpm exec playwright test tests/export.spec.ts` edits during export, verifies unchanged downloaded revision, stops polling at terminal status and refreshes expired links.
- [ ] **4.4 Local parity gate.** Create tests/fixtures/markers.mjs and tests/parity-report.md. DoD — `pnpm exec playwright test tests/parity.spec.ts` compares burnt-in frame IDs and caption/SFX onsets around every cut, checks decoded AAC against PCM reference and records cold seeks. Listen on headphones in Player and downloaded MP4. Record any clicks, syllable loss or drift before proceeding.
- [ ] **4.5 Modal packaging.** Create workers/media-worker/{Dockerfile,.dockerignore,modal_app.py,requirements.txt} and docs/modal.md. Edit M/env.mjs and .env.example for cloud bindings. DoD — `pnpm exec vitest run tests/container.live.test.ts` builds from workspace root, verifies Chromium, fonts, FFmpeg, static assets and bundle, excludes dev CLI and secrets, renders offline fixture and validates signed Modal dispatch contract.
- [ ] **4.6 Cloud smoke.** Edit docs/modal.md and tests/parity-report.md. DoD — `pnpm exec playwright test tests/modal.live.spec.ts` uses isolated Modal and reachable HTTPS callback, completes ingest → manual edit → AI edit → export → signed download, repeats parity checks, rejects foreign access and verifies failure telemetry. Record manual listening result. No production web deployment.
