# The media worker on Modal

Modal runs the same JavaScript as `pnpm dev`, in a container made from `workers/media-worker/Dockerfile`. A small endpoint checks each job's signature, starts the job and answers at once. The job reports to the web app like the local worker does.

| File in `workers/media-worker` | What it does |
|---|---|
| `modal_app.py` | The endpoint, one function each for ingest and export, and the image check |
| `dispatch.py` | Checks a signed job. The same rules as the local server |
| `Dockerfile`, `.dockerignore` | The image. Only files named in `.dockerignore` are sent to the builder |
| `requirements.txt` | Versions of the Modal client and the endpoint's web server |

## Cost

Modal's Starter plan has no monthly fee and includes $30 of compute a month ([pricing](https://modal.com/pricing), read on 2026-12-24). An export reserves 4 processor cores and 8 GiB, which costs about $0.004 a minute. Nothing runs, and nothing is charged, between jobs. Set a spending limit in Modal's settings before you use it.

## Set up once

1. Create a Modal account.
2. Install the client:

   ```powershell
   python -m pip install -r workers/media-worker/requirements.txt
   ```

3. Connect this computer. It opens the browser:

   ```powershell
   python -m modal setup
   ```

## Check the image

Builds the image on Modal and checks it from the inside, without secrets and with the network off: Chrome, FFmpeg, fonts for ten languages, the bundle, no private files, and one whole export. The first build takes several minutes.

```powershell
pnpm exec vitest run tests/container.live.test.ts
```

Then look at `test-results/container-captions.jpg`. Every script must be readable.

## Deploy the worker

The worker needs the https address where it can reach the web app. Send its settings to Modal, then deploy:

```powershell
node scripts/modal-secret.mjs https://your-web-app.example
```

```powershell
python -m modal deploy workers/media-worker/modal_app.py
```

The first command sends only the seven settings the worker uses, and prints their names. Modal does not get the storage keys, the database address or the sign-in keys. Run both again after a key or the address changes.

`deploy` prints the endpoint's address, like `https://name--reelchemy-worker-web.modal.run`. The web app needs it as `WORKER_ORIGIN`.

## Test it with the web app on this computer

Modal cannot reach `localhost`, so a tunnel lends the web app an https address for a while. **While the tunnel is open, anyone who knows the address can reach your development server.** Close it afterwards.

1. Start a tunnel. It needs [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), but no account. It prints an address ending in `trycloudflare.com`:

   ```powershell
   cloudflared tunnel --url http://localhost:3000
   ```

2. Run the two commands under "Deploy the worker" with that address.
3. In another terminal, set the two addresses for this window only:

   ```powershell
   $env:WORKER_ORIGIN = "https://name--reelchemy-worker-web.modal.run"
   ```

   ```powershell
   $env:WORKER_CALLBACK_ORIGIN = "https://words.trycloudflare.com"
   ```

4. Stop `pnpm dev`, then run the test. **It uses paid speech and AI credit**, once each, a few minutes of Modal compute, and some R2 and Neon operations. It needs `LLM_PROVIDER` and its key.

   ```powershell
   pnpm exec playwright test -c playwright.live.config.ts tests/modal.live.spec.ts
   ```

The browser stays on `http://localhost:3000`, so the bucket's CORS rules and Google sign-in do not change.

## Good to know

- An accepted job is remembered for seven days, so a repeated message never starts it twice.
- Modal can stop a job's machine and start the job again on another. That is safe: files are written once, and the web app counts only the first ending.
- A failed start answers 503. The web app then marks the attempt as failed, and the next click makes a new one.
- Logs hold job IDs and kinds of errors only: `python -m modal app logs reelchemy-worker`.
- To take it offline: `python -m modal app stop reelchemy-worker`.
