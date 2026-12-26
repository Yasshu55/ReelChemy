// Asks a model, once or with one repair, and keeps what every call used.
import { count, log, seconds } from "../log";
import type { CallStep } from "./limits";
import {
  allInput,
  LlmError,
  type LlmErrorCode,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
  NO_USAGE,
} from "./types";

/** One question to the model, for the trace and pipeline_runs. */
export interface ModelCall {
  step: CallStep;
  /** Unix milliseconds. */
  startedAt: number;
  latencyMs: number;
  usage: LlmUsage;
  /** Pictures that the model was shown. */
  images: number;
  /** How many answers to the same question came before it and were not good enough. */
  retry: number;
  /** Why the answer could not be used. Null if it could be read. */
  errorCode: LlmErrorCode | null;
}

/** What the calls cost and how they went, for pipeline_runs and the trace. */
export interface ModelRun {
  calls: ModelCall[];
  /** The totals of all calls. */
  latencyMs: number;
  usage: LlmUsage;
  /** Null if no answer arrived. */
  schemaValidFirstPass: boolean | null;
  repairs: number;
}

export const newRun = (): ModelRun => ({
  calls: [],
  latencyMs: 0,
  usage: NO_USAGE,
  schemaValidFirstPass: null,
  repairs: 0,
});

/** Adds the calls of a side question. How the main answer went stays as it is. */
export function addCalls(run: ModelRun, side: ModelRun): void {
  run.calls.push(...side.calls);
  run.latencyMs += side.latencyMs;
  run.usage = add(run.usage, side.usage);
}

/** Adds what was reported. Stays null if no call reported anything. */
function add(total: LlmUsage, more: LlmUsage): LlmUsage {
  const sum = (a: number | null, b: number | null) =>
    a === null && b === null ? null : (a ?? 0) + (b ?? 0);
  return {
    uncachedInputTokens: sum(total.uncachedInputTokens, more.uncachedInputTokens),
    cacheWriteTokens: sum(total.cacheWriteTokens, more.cacheWriteTokens),
    cacheWriteHourTokens: sum(total.cacheWriteHourTokens, more.cacheWriteHourTokens),
    cacheReadTokens: sum(total.cacheReadTokens, more.cacheReadTokens),
    outputTokens: sum(total.outputTokens, more.outputTokens),
    thinkingTokens: sum(total.thinkingTokens, more.thinkingTokens),
    reportedCostUsd: sum(total.reportedCostUsd, more.reportedCostUsd),
  };
}

/** What several conversations about one plan used together. */
export const joinRuns = (runs: readonly ModelRun[]): ModelRun =>
  runs.reduce<ModelRun>(
    (all, run) => ({
      calls: [...all.calls, ...run.calls],
      latencyMs: all.latencyMs + run.latencyMs,
      usage: add(all.usage, run.usage),
      schemaValidFirstPass:
        all.schemaValidFirstPass === null || run.schemaValidFirstPass === null
          ? (all.schemaValidFirstPass ?? run.schemaValidFirstPass)
          : all.schemaValidFirstPass && run.schemaValidFirstPass,
      repairs: all.repairs + run.repairs,
    }),
    newRun(),
  );

/** Shown for one answer. More would fill the screen. */
const MAX_REASONS = 6;

export type RunAnswer<T> = { ok: true; reading: T } | { ok: false; code: LlmErrorCode };

/**
 * Makes one call and adds it to the run. `read` says whether the answer has the
 * agreed form. A failed call can cost money too, so it is kept as well.
 */
export async function askModel<T extends { isValid: boolean; /** Why some ideas of a readable answer cannot be used. */ complaints?: readonly string[] }>(
  llm: LlmProvider,
  run: ModelRun,
  request: LlmRequest,
  read: (text: string) => T,
): Promise<RunAnswer<T>> {
  const startedAt = Date.now();
  const images = request.messages.reduce((count, message) => count + (message.images?.length ?? 0), 0);
  const record = (latencyMs: number, usage: LlmUsage, errorCode: LlmErrorCode | null) => {
    run.calls.push({ step: request.step, startedAt, latencyMs, usage, images, retry: run.repairs, errorCode });
    run.latencyMs += latencyMs;
    run.usage = add(run.usage, usage);
  };
  log("ai", `${request.step}: asking ${llm.model}, effort ${llm.effort}${images > 0 ? `, ${count(images, "picture")}` : ""}${run.repairs > 0 ? ", again" : ""}`);
  try {
    const { text, latencyMs, usage } = await llm.generate(request);
    const reading = read(text);
    log("ai", `${request.step}: ${reading.isValid || reading.complaints ? "answered" : "answered in the wrong form"} in ${seconds(latencyMs)}, tokens: ${allInput(usage) ?? "?"} in, ${usage.outputTokens ?? "?"} out`);
    if (reading.complaints && reading.complaints.length > 0) {
      log("ai", `${request.step}: ${count(reading.complaints.length, "idea")} should change`);
      // What stands in brackets can be a name that the model wrote.
      for (const reason of reading.complaints.slice(0, MAX_REASONS)) log("ai", `  - ${reason.replace(/ \([^)]*\)$/, "").slice(0, 200)}`);
    }
    record(latencyMs, usage, reading.isValid ? null : "llm_bad_answer");
    run.schemaValidFirstPass ??= reading.isValid;
    return { ok: true, reading };
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    record(error.latencyMs, error.usage, error.code);
    log("ai", `${request.step}: failed after ${seconds(error.latencyMs)}, ${error.code}`);
    // Says which limit in limits.ts is too small.
    if (error.code === "llm_truncated") console.warn(`AI answer cut off: ${request.step} reached ${request.maxOutputTokens} tokens`);
    return { ok: false, code: error.code };
  }
}
