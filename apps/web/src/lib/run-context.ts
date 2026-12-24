import { after } from "next/server";
import { getDb } from "../db/client";
import { getEnv } from "./env";
import { getLlmProvider } from "./llm";
import { getTracer } from "./llm/tracing";
import { driveRun, type RunContext } from "./run";

export function getRunContext(): RunContext {
  const env = getEnv();
  return { env, db: getDb(), chooseLlm: (model) => getLlmProvider(env, model), trace: getTracer(env, after) };
}

/** Goes on with a run after the answer of this request was sent. */
export function driveLater(projectId: string): void {
  const context = getRunContext();
  after(() => driveRun(context, projectId));
}
