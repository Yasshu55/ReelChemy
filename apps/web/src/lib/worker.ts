import type { WebEnv } from "./env";
import { log, short } from "./log";
import { signedHeaders } from "./webhook";

const DISPATCH_TIMEOUT_MS = 10_000;

export interface WorkerJob {
  kind: "ingest" | "render" | "asset" | "cutout" | "stills" | "frames" | "reference" | "graphic";
  jobId: string;
  /** Stored with the job. Polling fails the job once this has passed. */
  deadline: Date;
  /** Signed URLs and settings for this kind of job. Never a secret. */
  input: Record<string, unknown>;
}

/** The code is safe to store in pipeline_runs.errorCode. */
export class DispatchError extends Error {
  readonly code: "worker_unreachable" | "worker_rejected";

  constructor(code: DispatchError["code"], detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

/**
 * Hands a job to the worker, which answers before starting the work. After an
 * unreachable error the job may still have been accepted, so mark the attempt
 * failed and use a new job ID for the next one.
 */
export async function dispatchJob(
  env: WebEnv,
  { kind, jobId, deadline, input }: WorkerJob,
  send: typeof fetch = fetch,
): Promise<void> {
  const path = `/jobs/${kind}`;
  const body = Buffer.from(
    JSON.stringify({
      ...input,
      jobId,
      kind,
      deadline: deadline.toISOString(),
      callbackUrl: `${env.WORKER_CALLBACK_ORIGIN ?? env.APP_ORIGIN}/api/webhooks/worker/${kind}`,
    }),
  );
  let status: number;
  try {
    const response = await send(`${env.WORKER_ORIGIN}${path}`, {
      method: "POST",
      headers: signedHeaders(env.WORKER_DISPATCH_KEY, {
        method: "POST",
        path,
        jobId,
        body,
      }),
      body,
      // Workers do not support "error". A redirect fails the check below.
      redirect: "manual",
      signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
    });
    status = response.status;
    await response.body?.cancel();
  } catch {
    log("worker", `${kind} ${short(jobId)}: the worker cannot be reached`);
    throw new DispatchError("worker_unreachable");
  }
  if (status !== 202) {
    log("worker", `${kind} ${short(jobId)}: refused with status ${status}`);
    throw new DispatchError("worker_rejected", String(status));
  }
  log("worker", `${kind} ${short(jobId)}: sent`);
}
