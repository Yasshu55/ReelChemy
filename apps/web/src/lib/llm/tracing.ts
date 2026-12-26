// Sends one trace per AI edit or plan to Langfuse. It gets only counts, codes and IDs,
// never the prompt, the answer, a key or a URL, so none can end up in a trace.
import type { WebEnv } from "../env";
import type { ModelRun } from "./run";
import { allInput } from "./types";

const TIMEOUT_MS = 5_000;

export interface ModelReport {
  stage: "ai_patch" | "ai_plan";
  /** The attempt ID in pipeline_runs. The trace has the same one, without dashes. */
  attemptId: string;
  projectId: string;
  llm: { name: string; model: string; effort: string };
  /** Of the instructions, where they have one. */
  promptVersion?: string;
  run: ModelRun;
  /** A code of this app, never a text. Null if the result was saved. */
  errorCode: string | null;
}
export type Tracer = (report: ModelReport) => void;

type Value = string | number | boolean | null;

function attributes(values: Record<string, Value>) {
  return Object.entries(values)
    .filter(([, value]) => value !== null)
    .map(([key, value]) => ({
      key,
      value:
        typeof value === "boolean"
          ? { boolValue: value }
          : typeof value === "number"
            ? { doubleValue: value }
            : { stringValue: value },
    }));
}

const spanId = () => crypto.randomUUID().replaceAll("-", "").slice(-16);
/** Unix nanoseconds, which JSON numbers cannot hold exactly. */
const nanoseconds = (ms: number) => `${Math.round(ms)}000000`;

/** The body of an OTLP request, in its JSON form. */
export function buildTrace(
  { stage, attemptId, projectId, llm, promptVersion, run, errorCode }: ModelReport,
  environment: string,
) {
  const traceId = attemptId.replaceAll("-", "");
  const rootId = spanId();
  // Langfuse needs these on every span. One session per video adds up its cost.
  const shared = {
    "langfuse.trace.name": stage,
    "langfuse.session.id": projectId,
    "langfuse.environment": environment,
  };
  const span = (
    name: string,
    startedAt: number,
    endedAt: number,
    code: string | null,
    values: Record<string, Value>,
  ) => ({
    traceId,
    spanId: rootId,
    name,
    kind: 1,
    startTimeUnixNano: nanoseconds(startedAt),
    endTimeUnixNano: nanoseconds(endedAt),
    attributes: attributes({ ...shared, ...values }),
    status: code === null ? { code: 1 } : { code: 2, message: code },
  });

  const calls = run.calls.map((call, i) => {
    const { uncachedInputTokens, cacheWriteTokens, cacheWriteHourTokens, cacheReadTokens, outputTokens, thinkingTokens, reportedCostUsd } = call.usage;
    // Langfuse adds these up, so the thinking tokens must not be in both.
    const usage = {
      ...(uncachedInputTokens === null ? {} : { input: uncachedInputTokens }),
      ...(cacheWriteTokens === null ? {} : { input_cache_creation_5m: cacheWriteTokens }),
      ...(cacheWriteHourTokens === null ? {} : { input_cache_creation_1h: cacheWriteHourTokens }),
      ...(cacheReadTokens === null ? {} : { cache_read_input_tokens: cacheReadTokens }),
      ...(outputTokens === null
        ? {}
        : { output: Math.max(0, outputTokens - (thinkingTokens ?? 0)) }),
      ...(thinkingTokens === null ? {} : { output_reasoning_tokens: thinkingTokens }),
    };
    return {
      ...span(
        i === 0 ? "ask" : "repair",
        call.startedAt,
        call.startedAt + call.latencyMs,
        call.errorCode,
        {
          "langfuse.observation.type": "generation",
          "langfuse.observation.metadata.step": call.step,
          "langfuse.observation.metadata.effort": llm.effort,
          "langfuse.observation.model.name": llm.model,
          "langfuse.observation.metadata.provider": llm.name,
          "langfuse.observation.usage_details": JSON.stringify(usage),
          "langfuse.observation.cost_details":
            reportedCostUsd === null ? null : JSON.stringify({ total: reportedCostUsd }),
        },
      ),
      spanId: spanId(),
      parentSpanId: rootId,
    };
  });
  const startedAt = run.calls[0]?.startedAt ?? 0;
  const last = run.calls.at(-1);
  const root = span(
    stage,
    startedAt,
    last ? last.startedAt + last.latencyMs : startedAt,
    errorCode,
    {
      "langfuse.observation.type": "span",
      // Totals of all calls, as in pipeline_runs. Not as usage, or Langfuse
      // would count them twice.
      "langfuse.observation.metadata.result": errorCode ?? "saved",
      "langfuse.observation.metadata.prompt_version": promptVersion ?? null,
      "langfuse.observation.metadata.repairs": run.repairs,
      "langfuse.observation.metadata.schema_valid_first_pass": run.schemaValidFirstPass,
      "langfuse.observation.metadata.latency_ms": run.latencyMs,
      "langfuse.observation.metadata.input_tokens": allInput(run.usage),
      "langfuse.observation.metadata.output_tokens": run.usage.outputTokens,
      "langfuse.observation.metadata.thinking_tokens": run.usage.thinkingTokens,
      "langfuse.observation.metadata.cost_usd": run.usage.reportedCostUsd,
    },
  );
  return {
    resourceSpans: [
      {
        resource: { attributes: attributes({ "service.name": "reelchemy-web" }) },
        scopeSpans: [{ scope: { name: "reelchemy" }, spans: [root, ...calls] }],
      },
    ],
  };
}

type Settings = Pick<
  WebEnv,
  "NODE_ENV" | "LANGFUSE_BASE_URL" | "LANGFUSE_PROJECT_ID" | "LANGFUSE_SECRET_KEY"
>;

/**
 * Null without Langfuse settings. `defer` runs the sending after the response,
 * so Langfuse can never slow down or fail an edit.
 */
export function getTracer(
  env: Settings,
  defer: (send: () => Promise<void>) => void,
): Tracer | null {
  const { LANGFUSE_BASE_URL: base, LANGFUSE_PROJECT_ID: project, LANGFUSE_SECRET_KEY: key } = env;
  if (!base || !project || !key) return null;

  const send = async (report: ModelReport) => {
    let problem: string;
    try {
      const response = await fetch(`${base}/api/public/otel/v1/traces`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${key}`,
          "langfuse-project-id": project,
          "x-langfuse-ingestion-version": "4",
        },
        body: JSON.stringify(buildTrace(report, env.NODE_ENV)),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await response.body?.cancel();
      if (response.ok) return;
      problem = `HTTP ${response.status}`;
    } catch (error) {
      // Only the kind of error, since its text could repeat the request.
      problem = error instanceof Error ? error.name : "unknown";
    }
    console.warn(`AI trace not sent: ${problem}`);
  };
  return (report) => {
    try {
      defer(() => send(report));
    } catch {
      console.warn("AI trace not sent: could not start");
    }
  };
}
