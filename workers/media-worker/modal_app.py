"""Runs the media worker on Modal. See docs/modal.md.

A small endpoint checks the signature, starts the job and answers at once. The
job runs in a container made from the Dockerfile next to this file, with the
same TypeScript as on a developer's computer.
"""

import json
import os
import subprocess
import time
from pathlib import Path

import modal

# Locally this file is workers/media-worker/modal_app.py. In a container it is
# somewhere else, and the paths are not used there.
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent if modal.is_local() else HERE

app = modal.App("reelchemy-worker")
secret = modal.Secret.from_name(
    "reelchemy-worker",
    required_keys=["APP_ORIGIN", "R2_ACCOUNT_ID", "R2_BUCKET", "WORKER_DISPATCH_KEY", "WORKER_CALLBACK_KEY"],
)
# Jobs that were accepted, so a repeated message cannot start one twice. Modal
# forgets entries after seven days.
accepted = modal.Dict.from_name("reelchemy-accepted-jobs", create_if_missing=True)

if modal.is_local():
    worker_image = modal.Image.from_dockerfile(
        HERE / "Dockerfile",
        context_dir=ROOT,
        ignore=modal.FilePatternMatcher.from_file(HERE / ".dockerignore"),
        add_python="3.13",
    )
    web_image = (
        modal.Image.debian_slim(python_version="3.13")
        .pip_install_from_requirements(HERE / "requirements.txt")
        .add_local_python_source("dispatch")
    )
else:
    worker_image = web_image = None

# A little longer than the longest deadline that the endpoint accepts.
JOB_TIMEOUT_SECONDS = 61 * 60


def run_node(script, body=b"", **options):
    return subprocess.run(["node", f"workers/media-worker/{script}"], cwd="/app", input=body, **options)


# Two physical cores are four threads. Whisper would otherwise start one for each
# processor of the whole machine.
@app.function(
    image=worker_image,
    secrets=[secret],
    cpu=2,
    memory=4096,
    timeout=JOB_TIMEOUT_SECONDS,
    max_containers=4,
    env={"WHISPER_THREADS": "4"},
)
def ingest(body: bytes):
    run_node("src/run-job.ts", body, check=True)


# Four physical cores are eight threads. Each page that draws uses about one.
@app.function(
    image=worker_image,
    secrets=[secret],
    cpu=4,
    memory=8192,
    timeout=JOB_TIMEOUT_SECONDS,
    max_containers=4,
    env={"RENDER_CONCURRENCY": "6"},
)
def render(body: bytes):
    run_node("src/run-job.ts", body, check=True)


@app.function(image=web_image, secrets=[secret], timeout=60, max_containers=2)
@modal.concurrent(max_inputs=50)
@modal.asgi_app()
def web():
    from dispatch import MAX_BODY_BYTES, check as check_job
    from starlette.applications import Starlette
    from starlette.responses import JSONResponse
    from starlette.routing import Route

    async def health(_request):
        return JSONResponse({"result": "ok"})

    async def start(request):
        body = b""
        async for chunk in request.stream():
            body += chunk
            if len(body) > MAX_BODY_BYTES:
                return JSONResponse({"result": "body_too_large"}, 413)
        status, result, kind, job_id = check_job(
            os.environ, request.method, request.url.path, request.headers, body, time.time()
        )
        if status == 202:
            if not await accepted.put.aio(job_id, True, skip_if_exists=True):
                return JSONResponse({"result": "already_accepted"}, 202)
            try:
                # A picture takes a second, so it shares the containers of ingest.
                await {"ingest": ingest, "asset": ingest, "cutout": ingest, "frames": ingest, "reference": ingest, "render": render, "stills": render, "graphic": render}[kind].spawn.aio(body)
            except Exception:
                await accepted.pop.aio(job_id, None)
                return JSONResponse({"result": "not_started"}, 503)
        return JSONResponse({"result": result}, status)

    return Starlette(routes=[Route("/health", health), Route("/jobs/{kind}", start, methods=["POST"])])


# Checks the image itself, without secrets and without any network:
#   modal run workers/media-worker/modal_app.py
@app.function(image=worker_image, cpu=4, memory=8192, timeout=600, block_network=True, env={"RENDER_CONCURRENCY": "6", "WHISPER_THREADS": "4"})
def check_container() -> str:
    done = run_node("scripts/check-container.ts", stdout=subprocess.PIPE)
    return done.stdout.decode()


@app.local_entrypoint()
def main(output: str = ""):
    report = check_container.remote()
    if output:
        Path(output).write_text(report, encoding="utf-8")
    result = json.loads(report)
    result.pop("picture", None)
    print(json.dumps(result, indent=2, ensure_ascii=True))
    if result["problems"]:
        raise SystemExit(1)
