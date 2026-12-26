import { after } from "next/server";
import { getDb } from "../db/client";
import { getEnv } from "./env";
import { getLlmProvider, listModels } from "./llm";
import { getTracer } from "./llm/tracing";
import { driveRun, type RunContext } from "./run";
import { type receiveReferenceEvent, writeStyle } from "./user-styles";

export function getRunContext(): RunContext {
  const env = getEnv();
  return { env, db: getDb(), chooseLlm: (model) => getLlmProvider(env, model), trace: getTracer(env, after) };
}

/** Goes on with a run after the answer of this request was sent. */
export function driveLater(projectId: string): void {
  const context = getRunContext();
  after(() => driveRun(context, projectId));
}

/** Has the style of a reference video written after the answer of this request was sent. */
export function writeStyleLater(...[row, reading]: Parameters<NonNullable<Parameters<typeof receiveReferenceEvent>[2]>>): void {
  const context = getRunContext();
  after(() => writeStyle({ ...context, model: listModels(context.env)[0]?.id ?? "none" }, row, reading));
}
