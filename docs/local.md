# Local setup

Local development uses plain `http://localhost:3000`. You do not need a local certificate authority or HTTPS.

## Prerequisites

| Tool | Version | Needed from | Windows install |
|---|---|---|---|
| Node.js | 22.19 or later in the 22 line | now | `winget install OpenJS.NodeJS.22` |
| pnpm | 10.34.10 | now | `npm install --global pnpm@10.34.10` |
| FFmpeg and FFprobe | 6 or later | ticket 1.8 | `winget install Gyan.FFmpeg` |
| WSL 2 with Ubuntu | any current | ticket 3.5 | `wsl --install` |

The workspace targets Node 22. On another major version pnpm only warns, but the doctor fails. With nvm-windows, run `nvm install 22` and then `nvm use 22`.

## First run

In PowerShell, from the repository root:

```powershell
pnpm install
Copy-Item .env.example .env.local
node scripts/auth-keys.ts
node scripts/doctor.ts
pnpm typecheck
pnpm test
pnpm dev
```

Then open http://localhost:3000.

`pnpm dev` starts the web app and the media worker, and Ctrl+C stops both. The worker listens only on `127.0.0.1:4100`.

It also builds the export bundle, `workers/media-worker/build/composition`, if the composition changed. That takes about half a minute the first time. Until then an export fails with `render_no_bundle`. To build it alone, run `pnpm --filter @reelchemy/media-worker bundle`.

The doctor prints one line per check. `fail` blocks the current ticket and sets exit code 1. `warn` marks something a later ticket needs. It prints setting names, never values.

`pnpm test` needs FFmpeg, FFprobe and Python 3.11 or later. It creates small test videos, and checks the cloud endpoint's Python code. Set `PYTHON` to its full path if it is not on `PATH`. After installing FFmpeg, open a new terminal and restart your editor so they see the new `PATH`.

If a tool is installed but not on `PATH`, set its full path in `FFMPEG_PATH` or `FFPROBE_PATH`.

Install dependencies separately in Windows and WSL. The two need different native binaries, so they cannot share one `node_modules` folder.

A warning such as `AI answer cut off: plan reached 32000 tokens` in the log of the web app means that a limit in `apps/web/src/lib/llm/limits.ts` is too small for the effort. Thinking counts toward these limits.

## Settings

All processes read `.env.local` in the repository root, which git ignores. Each process validates only its own settings when it starts. Variables already set in your shell win over the file.

| Setting | Read by | Ticket | Notes |
|---|---|---|---|
| `APP_ORIGIN` | web, worker | 0.2 | Exact origin, no trailing slash. HTTPS is required in production |
| `FFMPEG_PATH`, `FFPROBE_PATH` | worker | 0.2 | Optional |
| `RENDER_BROWSER_PATH` | worker | 4.1 | Optional. Full path of a `chrome-headless-shell`. Without it, the first export downloads one of about 100 MB |
| `R2_ACCOUNT_ID`, `R2_BUCKET` | web, worker | 0.8 | Required. Test bucket only |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | web | 0.8 | Required. The worker never uses them |
| `DATABASE_URL` | web | 1.1 | Required. Neon test branch |
| `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ACTIVE_KID`, `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEYS`, `AUTH_COOKIE_SECRET` | web | 1.2, 1.4 | Required. Created by `node scripts/auth-keys.ts` |
| `WORKER_ORIGIN` | web | 1.7 | Required. Created by `node scripts/auth-keys.ts`. HTTPS is required in production |
| `WORKER_CALLBACK_ORIGIN` | web | 4.5 | Only for a worker on Modal and a web app on this computer. See [modal.md](modal.md) |
| `RENDER_CONCURRENCY` | worker | 4.5 | Optional. Pages that draw an export at once |
| `WORKER_DISPATCH_KEY`, `WORKER_CALLBACK_KEY` | web, worker | 1.7 | Required, and must differ. Created by the same script |
| `INGEST_DEADLINE_SECONDS` | web | 1.7 | Optional, default 900. Files over 100 MiB get more, up to an hour |
| `RENDER_DEADLINE_SECONDS` | web | 4.2 | Optional, default 1800. Exports over a minute get more, up to an hour. Includes the wait for earlier exports |
| `WORKER_PORT` | worker | 1.7 | Optional, default 4100. Must match `WORKER_ORIGIN` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | web | 1.4 | Required. OAuth web client |
| `DEEPGRAM_API_KEY` | worker | 1.10 | Needed only for projects that use Deepgram, the default |
| `SARVAM_API_KEY` | worker | 1.11 | Needed only for projects whose speech is written down by Sarvam |
| `WHISPER_MODEL` | worker | S8 | Needed only for projects that use Whisper. Full path of the ggml model file |
| `WHISPER_LANGUAGE`, `WHISPER_GPU` | worker | S8 | Optional, default `auto` and `false` |
| `WHISPER_FFMPEG_PATH`, `WHISPER_THREADS` | worker | U.11 | Optional. An FFmpeg only for Whisper, and its number of threads. The container for Modal sets both |
| `STT_PROVIDERS` | web | U.11 | Optional, such as `deepgram,whisper`. The providers that the worker is set up for. With two or more, the user can choose one for each video in the start box. Must include the default |
| `STT_PROVIDER` | web, worker | S8 | Optional, default `deepgram`. Who writes down the speech of new uploads, unless the user chooses another: `deepgram`, `sarvam` or `whisper`. With `whisper` the worker checks at start that it can run |
| `LLM_PROVIDER`, `LLM_MODEL` | web | 3.1 | Optional. For prompt edits and the automatic edit. Without a model a video gets captions and cuts only. `anthropic`, `openai`, `google` or, in development, `local-cli`. `anthropic` and `local-cli` work without `LLM_MODEL`, and then use Claude Sonnet 5.6 |
| `LLM_MODELS` | web | S8 | Optional. Several models in one list, see below. The first one is used. Wins over `LLM_PROVIDER` and `LLM_MODEL` |
| `LLM_REASONING` | web | 3.1 | Optional, default `high`. How hard the model thinks. Claude, also in Claude Code, takes `low`, `medium`, `high`, `xhigh` and `max`. OpenAI also takes `none` and `minimal`, and Gemini all but `max`. One model may know fewer, and then the vendor refuses the call. `max` costs much more than `high` |
| `LLM_VISION` | web | S8 | Optional, `true` or `false`: whether the one model can see. Default `true` for `anthropic` and `local-cli`, else `false` |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | web | 3.1, S8 | Only the keys of the chosen vendors are needed |
| `ALLOW_LOCAL_CLI_LLM` | web, local AI | 3.2 | Development only. Must be exactly `true` for `LLM_PROVIDER=local-cli` |
| `WIKIMEDIA_CONTACT` | web | U.6 | Optional. An email address or an `https` address. Photos and clips for the automatic edit come from Wikimedia Commons, which asks each program to name a contact. It is sent with every search and download. Without it nothing is searched. The web app passes it to the worker with each job, so Modal needs no setting for it |
| `LOCAL_CLI_PATH` | local AI | 3.2 | Optional. Full path of `claude.exe` if it is not on PATH |
| `LOCAL_CLI_PORT` | web, local AI | 3.2 | Optional, default 4101 |
| `LANGFUSE_BASE_URL`, `LANGFUSE_PROJECT_ID`, `LANGFUSE_SECRET_KEY` | web | 3.4 | Optional, all three or none. Sends tokens, cost, time and result of each AI edit to Langfuse, never any text. The base URL depends on your region |

A setting takes effect once its ticket adds it to `apps/web/src/lib/env.ts` or `workers/media-worker/src/env.ts`. Setting it earlier is harmless.

### Choosing AI models

The dashboard has no choice of a model. Set it in `.env.local`, and start the app again after a change:

```text
LLM_MODEL=claude-opus-5-6
LLM_REASONING=high
```

Instead, `LLM_MODELS` can hold 1 to 12 models as one line of JSON. The first one is used. A request to the API can name another. It wins over the two lines above, so leave it out if you use them.

```text
LLM_MODELS='[{"id":"sonnet","name":"Claude Sonnet","provider":"anthropic","model":"claude-sonnet-5-6"},{"id":"opus","name":"Claude Opus","provider":"anthropic","model":"claude-opus-5-6","reasoning":"medium"},{"id":"gpt","name":"OpenAI","provider":"openai","model":"YOUR_MODEL","vision":true}]'
```

Each entry has `id` (up to 40 letters, digits, `.`, `_` or `-`), `name`, `provider` and `model`, and may have `vision` and `reasoning` (default `high`, the same levels as `LLM_REASONING`). Each needs the key of its vendor. Recommended Claude models are `claude-opus-5-6`, `claude-sonnet-5-6` and `claude-haiku-5-5`. Claude can see unless `vision` is `false`, the other hosted models only with `"vision": true`.

### Comparing models

1. On the dashboard write a name such as `invoices` into **Tag** and start. When the video is done, set the other model in `.env.local`, start the app again, and start the same raw clip with the same tag.
2. Open **Costs and times** on the dashboard, or run `pnpm runs:report --tag invoices`. It prints the runs side by side and writes `runs-report.csv`. `--csv other.csv` and `--limit 20` are possible too.

The script reads the database of `DATABASE_URL` in `.env.local`, for all users, and changes nothing in it. Migration 0013 must be applied first.

The cost comes from the prices in `apps/web/src/lib/llm/prices.ts`, each with its page and day. Add a row there for another model. A short name such as `haiku` has no row, so use the full ID. Claude Code also reports a cost of its own, which stands in a line of its own. "At least" means that some calls did not say what they used, or that their model has no price. Calls from before migration 0013 have no cost by the table.

### What the terminal shows

The web app and the worker write one short line when a call begins and one when its answer is there, with the time and what came back:

```text
15:59:02 [speech] calling deepgram with 17.8 s of sound
15:59:04 [speech] deepgram (nova-3) answered in 2.1 s: 61 words
15:59:31 [ai] storyboard: asking claude-sonnet-5-6, effort high, 1 picture
15:59:52 [wikimedia] answered in 0.8 s: 30 videos, 21 of a type and size that can be used
15:59:58 [wikimedia] the AI looked at 2 clips and chose a file for 1
```

"3 ideas should change" is normal: some ideas of the AI broke a rule of the editor. The lines below it say which, and the AI is asked once to correct them. What still fails is left out of the video.

To see the pictures that Wikimedia returned, open the finished video on the dashboard and then **What Wikimedia found**. It shows each search, the picture that the AI chose, the ones it rejected, and why. Edits from before this was added show nothing there.

The IDs are the first 8 characters of the project or of the job. `lib/log.ts` in the web app and `src/log.ts` in the worker write them. Never log a key, a signed address, a prompt, a transcript or search words.

### Session and worker keys

`node scripts/auth-keys.ts` adds any missing session and worker settings to `.env.local`. It never replaces or prints a value.

To change the signing key without signing anyone out:

1. Add the new public key to `JWT_PUBLIC_KEYS`, deploy, and wait 5 minutes for caches of `/.well-known/jwks.json` to expire.
2. Point `JWT_PRIVATE_KEY` and `JWT_ACTIVE_KID` at the new key, and deploy.
3. Wait at least 16 minutes for old tokens to expire, then remove the old public key.

### Local AI tool

For development, prompts can go to the Claude Code program on this computer instead of a paid API. It uses your own Claude sign-in and counts toward its limits.

1. Install Claude Code and run `claude` once to sign in. A native `claude.exe` is needed. The `.cmd` file of an npm install is refused.
2. In `.env.local` set `LLM_PROVIDER=local-cli` and `ALLOW_LOCAL_CLI_LLM=true`. The dashboard then offers Claude Sonnet 5.6 and Claude Opus 5.6. Set `LLM_MODEL`, such as `haiku`, to use only that model. If `claude.exe` is not on PATH, also set `LOCAL_CLI_PATH`. `LLM_REASONING` and the limits of each call reach the program as they are set.
3. Run `pnpm dev`. It then also starts the local AI server on `127.0.0.1:4101`.

The tool runs without tools, settings, MCP servers or your project folder, and an answer is refused if it reports any of them as active. The web app does not start in production with this provider.

Its prompt cache is on, also if your own settings turn it off. A second call within 5 minutes reads the instructions from the cache.

## Accounts

Use separate test resources. Live tests write and delete data.

### Cloudflare R2

Follow [storage.md](storage.md).

### Neon, before ticket 1.1

Create a project, then an empty branch for tests. Copy that branch's connection string into `DATABASE_URL`.

To create or update the tables, run:

```powershell
pnpm --filter @reelchemy/web db:migrate
```

`pnpm test` checks the migrations on an in-process Postgres and never contacts Neon. `pnpm exec vitest run tests/db.live.test.ts` applies them to the Neon branch and checks the constraints there. It keeps no rows and stops if the branch holds unrelated tables. Run it only after a migration changes, because it uses the plan's compute allowance. The same goes for `refresh.live.test.ts` and `ingest-db.live.test.ts`, which race real connections and delete their own rows.

After editing `apps/web/src/db/schema.ts`, run `pnpm --filter @reelchemy/web db:generate` and commit the new migration.

### Google OAuth, before ticket 1.4

Create an OAuth client of type **Web application**. Add the redirect URI `http://localhost:3000/api/auth/google/callback`. While the consent screen is in testing, only the accounts you add as test users can sign in.

### Deepgram and Sarvam, before tickets 1.10 and 1.11

Create one API key with each provider. Live transcription tests use paid credit.

### Whisper, on this computer

A third speech provider. It is free, runs in the media worker and does not tell speakers apart. The container for Modal brings its own, see [modal.md](modal.md). These steps are for your own computer.

1. Check that FFmpeg has the filter: `ffmpeg -hide_banner -h filter=whisper`. It needs FFmpeg 9 or later built with whisper.cpp, such as the "full" build from gyan.dev.
2. Download a model, for example `ggml-large-v3-turbo.bin` (about 1.6 GB) from <https://huggingface.co/ggerganov/whisper.cpp/tree/main>. Keep it outside the repository.
3. In `.env.local` set `WHISPER_MODEL` to its full path, such as `D:\models\ggml-large-v3-turbo.bin`, set `STT_PROVIDER=whisper`, and restart `pnpm dev`.

`STT_PROVIDERS=deepgram,whisper` offers both under "Speech to text" in the start box, for each video. `STT_PROVIDER=whisper` makes it the default for new uploads. A project keeps the provider it was uploaded with.

To compare it with a transcript that is already stored, without any paid call, run this in `workers/media-worker`:

```powershell
node scripts/compare-speech.ts <audio.wav> <speech.json>
```

It prints the word error rate, how far the word starts are apart and the time taken. Words that are the same but written in another script, such as Hindi in Latin letters, count as errors.

## End-to-end test

The same browser test runs in two ways. Both need Google Chrome, FFmpeg, free ports 3000 and 4100, and the clip described in [speech.md](../tests/fixtures/speech.md) at `tests/fixtures/local/speech.mp4`. Stop `pnpm dev` first.

Offline, with stand-ins for Neon, R2, Deepgram and Sarvam. It is free, ignores `.env.local` and contacts nobody:

```powershell
pnpm exec playwright test
```

This runs all browser tests. The editor's tests make their own clip, so they need only Chrome and FFmpeg. To run one file, add its path, such as `tests/player.spec.ts`.

Live, with the real services. **This uses paid speech credit** for two transcriptions of the clip, about 6 R2 writes and 15 R2 reads, and some Neon compute. Run it once, with the account owner's agreement, after a change that the offline run cannot prove:

```powershell
pnpm exec playwright test -c playwright.live.config.ts
```

To repeat only one provider, add `-g "sarvam turns"` or `-g "deepgram turns"`.

The test signs in as two users it creates itself, not through Google. It deletes them, their projects and their files at the end. Screenshots are in `test-results`.

## Workers preview

The app is deployed to Cloudflare Workers, which run it in workerd, not in Node.js. OpenNext makes that build. It fails on Windows, which refuses the symlinks it needs, so run it in WSL or Linux.

Use a separate copy of the repository inside the WSL home folder, with Node 22 and pnpm 10.34.10 for Linux and its own `pnpm install`. Do not run `pnpm install` for WSL in the Windows folder. In that copy:

```bash
pnpm exec vitest run tests/runtime.live.test.ts
```

This takes about a minute and is free. It builds the app, makes the files that a deployment would upload, checks them, and runs them in workerd in production mode. The database, storage, media worker, AI and Langfuse are stand-ins, and it needs no `.env.local`. Port 4199 must be free.

With `LIVE_LLM=1`, `OPENAI_API_KEY` and `LLM_MODEL` set, it also sends one real AI edit, or two requests if the answer needs a repair. That uses OpenAI credit.

To check only the files, for example before a deployment:

```bash
pnpm --filter @reelchemy/web exec opennextjs-cloudflare build
node scripts/check-bundle.ts
```

It fails if the server code contains the media worker, tools that start programs, test code or a value from `.env.local`, or is larger than the 3 MiB (compressed) of Workers Free.

### Processor time

Workers Free allows 10 ms of processor time per request. The test prints the time per request of the whole local workerd process, warm, as an average of 100 requests. Two runs on 2026-12-23 in WSL:

| Route | ms |
|---|---|
| A static file | 2 |
| `GET /.well-known/jwks.json`, no database | 5–8 |
| `GET /login`, signed out | 12–15 |
| `GET /dashboard` | 15–18 |
| `GET /editor/[id]` | 10–12 |
| `GET /api/projects/[id]` | 14–15 |
| `POST /api/projects/[id]/edl/manual` | 10–12 |

These include the overhead of the local tools and are not what Cloudflare bills, so they cannot prove that Free is enough. They are close to or above its limit, so plan for Workers Paid until real numbers from a deployment say otherwise.
