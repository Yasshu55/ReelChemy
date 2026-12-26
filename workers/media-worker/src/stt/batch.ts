// Sarvam's Batch API, for one file longer than 30 s. The steps are create,
// upload, start, poll and fetch. A job is billed once it starts, so a retry
// continues the job it already has.
import { z } from "zod";
import { log } from "../log.ts";
import { requestJson, requestText, SttError } from "./provider.ts";

const JOBS_URL = "https://api.sarvam.ai/speech-to-text/job/v1";
const FILE_NAME = "speech.wav";
const REQUEST_TIMEOUT_MS = 30_000;
const TRANSFER_TIMEOUT_MS = 60_000;
/** Polling starts fast, slows down, and stops at the deadline. */
const FIRST_POLL_MS = 2_000;
const MAX_POLL_MS = 15_000;
export const BATCH_DEADLINE_MS = 600_000;

const JobIdSchema = z.string().regex(/^[\w-]{1,100}$/);
const CreatedSchema = z.object({ job_id: JobIdSchema });
// Signed storage addresses. They work without a key, so never log or store them.
const LinksSchema = z.record(
  z.string(),
  z.object({ file_url: z.url({ protocol: /^https$/ }) }),
);
const UploadSchema = z.object({
  upload_urls: LinksSchema,
  storage_container_type: z.string(),
});
const DownloadSchema = z.object({ download_urls: LinksSchema });
const StatusSchema = z.object({
  job_state: z.enum(["Accepted", "Pending", "Running", "Completed", "Failed"]),
  job_details: z
    .array(
      z.object({
        state: z.string().nullish(),
        outputs: z.array(z.object({ file_name: z.string().min(1) })).nullish(),
      }),
    )
    .nullish(),
});
type Status = z.infer<typeof StatusSchema>;

/** Problems that may pass. Asking for a status again is free and safe. */
const TRANSIENT = new Set(["unavailable", "rate_limited", "timeout"]);

function check<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new SttError("invalid_response");
  return result.data;
}

const isCode = (error: unknown, code: string) => error instanceof SttError && error.code === code;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new SttError("aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

/** Storage answers 403 for an expired link. That says nothing about the API key. */
async function storage<T>(transfer: Promise<T>): Promise<T> {
  try {
    return await transfer;
  } catch (error) {
    if (isCode(error, "unauthorized") || isCode(error, "rejected")) {
      throw new SttError("unavailable");
    }
    throw error;
  }
}

/** Transcribes one file and returns the job ID with the unchecked result file. */
export async function runBatch(options: {
  send: typeof fetch;
  /**
   * authentication, sent only to
   * Sarvam's API and never to storage
   */
  headers: Record<string, string>;
  parameters: Record<string, string>;
  wav: Uint8Array<ArrayBuffer>;
  signal: AbortSignal;
  /** a job from an earlier attempt */
  batchId?: string | null;
  /**
   * saves a new
   * job's ID. The job starts only after this succeeds.
   */
  onBatchId?: (batchId: string) => Promise<void>;
}): Promise<{ batchId: string; raw: unknown }> {
  const { send, headers, parameters, wav, signal, onBatchId } = options;

  const call = (
    method: "GET" | "POST",
    path: string,
    body?: object,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ) =>
    requestJson(send, `${JOBS_URL}${path}`, {
      method,
      headers: body ? { ...headers, "content-type": "application/json" } : headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal,
      timeoutMs,
    });

  const readStatus = async (id: string, timeoutMs?: number) =>
    check(StatusSchema, await call("GET", `/${id}/status`, undefined, timeoutMs));

  async function uploadAndStart(id: string) {
    const links = check(
      UploadSchema,
      await call("POST", "/upload-files", { job_id: id, files: [FILE_NAME] }),
    );
    const url = links.upload_urls[FILE_NAME]?.file_url;
    if (!url) throw new SttError("invalid_response");
    await storage(
      requestText(send, url, {
        method: "PUT",
        headers: {
          "content-type": "audio/wav",
          ...(links.storage_container_type.startsWith("Azure")
            ? { "x-ms-blob-type": "BlockBlob" }
            : {}),
        },
        body: wav,
        signal,
        timeoutMs: TRANSFER_TIMEOUT_MS,
      }),
    );
    await call("POST", `/${id}/start`);
  }

  async function waitForEnd(id: string): Promise<Status> {
    const deadline = performance.now() + BATCH_DEADLINE_MS;
    let wait = FIRST_POLL_MS;
    for (;;) {
      const left = deadline - performance.now();
      if (left <= 0) throw new SttError("timeout");
      try {
        const status = await readStatus(
          id,
          Math.ceil(Math.min(left, REQUEST_TIMEOUT_MS)),
        );
        if (status.job_state === "Completed" || status.job_state === "Failed") {
          return status;
        }
      } catch (error) {
        if (!(error instanceof SttError && TRANSIENT.has(error.code))) throw error;
      }
      await sleep(Math.min(wait, Math.max(0, deadline - performance.now())), signal);
      wait = Math.min(wait * 1.5, MAX_POLL_MS);
    }
  }

  /** Continues an earlier job. Returns false if a new one is needed. */
  async function resume(id: string) {
    let state;
    try {
      state = (await readStatus(id)).job_state;
    } catch (error) {
      // Sarvam answers 400 for a job it does not know.
      if (isCode(error, "rejected")) return false;
      throw error;
    }
    if (state === "Failed") return false;
    if (state === "Accepted") {
      try {
        await uploadAndStart(id);
      } catch (error) {
        // The earlier attempt may have started it a moment ago.
        if (!isCode(error, "rejected")) throw error;
      }
    }
    return true;
  }

  const earlier = JobIdSchema.safeParse(options.batchId).data;
  let batchId = earlier;
  if (batchId === undefined || !(await resume(batchId))) {
    const created = await call("POST", "", { job_parameters: parameters });
    batchId = check(CreatedSchema, created).job_id;
    await onBatchId?.(batchId);
    await uploadAndStart(batchId);
    log("speech", "sarvam took the file as a batch job, waiting for it");
  } else {
    log("speech", "sarvam still has the batch job of the last attempt, waiting for it");
  }

  const status = await waitForEnd(batchId);
  if (status.job_state === "Failed") throw new SttError("unavailable");
  const [detail, ...others] = status.job_details ?? [];
  const output = detail?.outputs?.[0]?.file_name;
  if (others.length > 0 || !detail) throw new SttError("invalid_response");
  if (detail.state !== "Success") throw new SttError("unavailable");
  if (!output) throw new SttError("invalid_response");

  const links = check(
    DownloadSchema,
    await call("POST", "/download-files", { job_id: batchId, files: [output] }),
  );
  const url = links.download_urls[output]?.file_url;
  if (!url) throw new SttError("invalid_response");
  const raw = await storage(
    requestJson(send, url, { signal, timeoutMs: TRANSFER_TIMEOUT_MS }),
  );
  return { batchId, raw };
}
