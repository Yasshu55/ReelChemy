"""Checks a signed job before the cloud accepts it, SPEC.md §6.3.

src/transport.ts and src/local-server.ts do the same on a developer's
computer. Change them together. tests/dispatch.test.ts runs this file against
the web app's own signatures. It needs nothing but Python.
"""

import base64
import hashlib
import hmac
import json
import re
from datetime import datetime, timezone

MAX_BODY_BYTES = 2_000_000
MAX_CLOCK_SKEW_SECONDS = 300
MAX_JOB_SECONDS = 60 * 60
UUID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
PATH = re.compile(r"/jobs/(ingest|render|asset|cutout|stills|frames|reference|graphic)")


def is_signed(key, method, path, headers, body, now):
    """True only for a recent message from the web app. Headers are lower case."""
    job_id = headers.get("x-worker-job", "")
    timestamp = headers.get("x-worker-timestamp", "")
    signature = headers.get("x-worker-signature", "")
    if not UUID.fullmatch(job_id) or not re.fullmatch(r"[0-9]{10}", timestamp):
        return False
    if not re.fullmatch(r"[0-9a-f]{64}", signature):
        return False
    if abs(now - int(timestamp)) > MAX_CLOCK_SKEW_SECONDS:
        return False
    secret = base64.urlsafe_b64decode(key + "=" * (-len(key) % 4))
    message = f"reelchemy-v1\n{timestamp}\n{method}\n{path}\n{job_id}\n".encode() + body
    expected = hmac.new(secret, message, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


def check(env, method, path, headers, body, now):
    """Returns (status, result, kind, job ID). Kind and ID only with 202."""

    def refuse(status, result):
        return status, result, None, None

    match = PATH.fullmatch(path)
    if not match:
        return refuse(404, "not_found")
    if method != "POST":
        return refuse(405, "method_not_allowed")
    if len(body) > MAX_BODY_BYTES:
        return refuse(413, "body_too_large")
    if not is_signed(env["WORKER_DISPATCH_KEY"], method, path, headers, body, now):
        return refuse(401, "unauthorized")
    kind = match[1]
    try:
        job = json.loads(body)
        job_id, callback, deadline = job["jobId"], job["callbackUrl"], job["deadline"]
        if job["kind"] != kind or job_id != headers["x-worker-job"]:
            return refuse(400, "invalid_job")
        ends = datetime.fromisoformat(deadline).astimezone(timezone.utc).timestamp()
    except (ValueError, KeyError, TypeError, RecursionError):
        return refuse(400, "invalid_job")
    # Results go to the configured web app and nowhere else.
    if callback != f"{env['APP_ORIGIN']}/api/webhooks/worker/{kind}":
        return refuse(403, "callback_not_allowed")
    if not 0 < ends - now <= MAX_JOB_SECONDS:
        return refuse(400, "invalid_deadline")
    return 202, "accepted", kind, job_id
