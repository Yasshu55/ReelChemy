# Local setup

Local development uses plain `http://localhost:3000`. You do not need a local certificate authority or HTTPS.

## Prerequisites

| Tool | Version | Needed from | Windows install |
|---|---|---|---|
| Node.js | 22.19 or later in the 22 line | now | `winget install OpenJS.NodeJS.22` |
| pnpm | 10.34.10 | now | `npm install --global pnpm@10.34.10` |
| FFmpeg and FFprobe | 6 or later | ticket 1.8 | `winget install Gyan.FFmpeg` |
| WSL 2 with Ubuntu | any current | ticket 3.5 | `wsl --install` |

Other Node major versions fail at `pnpm install`, because the workspace pins Node 22.

## First run

In PowerShell, from the repository root:

```powershell
pnpm install
Copy-Item .env.example .env.local
node scripts/doctor.mjs
pnpm typecheck
pnpm test
pnpm dev
```

Then open http://localhost:3000.

The doctor prints one line per check. `fail` blocks the current ticket and sets exit code 1. `warn` marks something a later ticket needs. It prints setting names, never values.

If a tool is installed but not on `PATH`, set its full path in `FFMPEG_PATH` or `FFPROBE_PATH`.

Install dependencies separately in Windows and WSL. The two need different native binaries, so they cannot share one `node_modules` folder.

## Settings

All processes read `.env.local` in the repository root, which git ignores. Each process validates only its own settings when it starts. Variables already set in your shell win over the file.

| Setting | Read by | Ticket | Notes |
|---|---|---|---|
| `APP_ORIGIN` | web | 0.2 | Exact origin, no trailing slash. HTTPS is required in production |
| `FFMPEG_PATH`, `FFPROBE_PATH` | worker | 0.2 | Optional |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` | web | 0.8 | Test bucket only |
| `DATABASE_URL` | web | 1.1 | Neon test branch |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | web | 1.4 | OAuth web client |
| `DEEPGRAM_API_KEY` | worker | 1.10 | |
| `SARVAM_API_KEY` | worker, later web | 1.11 | |

A setting takes effect once its ticket adds it to `env.ts` or `env.mjs`. Setting it earlier is harmless.

## Accounts

Use separate test resources. Live tests write and delete data.

### Cloudflare R2, before ticket 0.8

1. In the Cloudflare dashboard, open R2 and create a private bucket such as `reelchemy-test`. Leave public access off.
2. Open **Manage API tokens** and create a token with **Object Read & Write**, limited to that bucket.
3. Copy the Access Key ID and Secret Access Key. The secret is shown only once.
4. Put the account ID, both keys and the bucket name in `.env.local`.

That token cannot change bucket configuration, so it cannot apply the CORS and lifecycle rules in ticket 0.8. Apply those from the dashboard, or with Wrangler after `pnpm --filter @reelchemy/web exec wrangler login`. The app then never holds an admin key.

### Neon, before ticket 1.1

Create a project, then an empty branch for tests. Copy that branch's connection string into `DATABASE_URL`.

### Google OAuth, before ticket 1.4

Create an OAuth client of type **Web application**. Add the redirect URI `http://localhost:3000/api/auth/google/callback`.

### Deepgram and Sarvam, before tickets 1.10 and 1.11

Create one API key with each provider. Live transcription tests use paid credit.

## Workers preview

`pnpm --filter @reelchemy/web preview` builds with OpenNext and serves the app in workerd. Run it in WSL or Linux. Ticket 3.5 makes this a gate.
