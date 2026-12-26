// What a model could answer for the invoice clip, and a stand-in for a model.
import { type Group, sceneOf } from "../../packages/editorial/src/index.ts";
import { LlmError, type LlmProvider, type LlmRequest, type LlmUsage, NO_USAGE } from "../../apps/web/src/lib/llm/types.ts";
import { operations } from "./invoice-edit.ts";

const [cut, focus, noFocus, script, opening, paper, chart, ending] = operations as [
  Group["operations"][number], ...Group["operations"],
] & Record<number, Group["operations"][number]>;
const idea = (kind: string, reason: string, ...list: unknown[]) => ({
  kind, reason, uncertain: false, needs: [], operations: list,
});

/** The hand-made edit of invoice-edit.ts, as ideas with a reason each. */
export const goodAnswer = () => ({
  summary: "Cut one false start and show the time you save.",
  groups: [
    idea("cut", "You start this sentence twice. The second time is complete.", cut),
    idea("captions", "One strong phrase in each sentence.", focus, noFocus, script),
    idea("scene", "Your loss opens the story, so we stay with you.", opening),
    idea("scene", "The pile shows how much there was.", paper),
    idea("scene", "Two bars make the saving clear at once.", chart),
    idea("scene", "The payoff belongs to your face.", ending),
  ],
});

export const usage: LlmUsage = { ...NO_USAGE, uncachedInputTokens: 1_000, cacheWriteTokens: 0, cacheReadTokens: 8_000, outputTokens: 1_500, reportedCostUsd: 0.002 };
type Reply = string | object | LlmError | (() => Promise<string>);

/** Answers each call in turn, and keeps what it was asked. */
export function standInModel(...replies: Reply[]) {
  const calls: LlmRequest[] = [];
  const llm: LlmProvider = {
    name: "stand-in",
    model: "m-1",
    effort: "high",
    async generate(request) {
      calls.push(request);
      const reply = replies[calls.length - 1];
      if (reply === undefined) throw new Error("unexpected call");
      if (reply instanceof LlmError) throw reply;
      const text = typeof reply === "function" ? await reply() : typeof reply === "string" ? reply : JSON.stringify(reply);
      return { text, usage, latencyMs: 100 };
    },
  };
  return { llm, calls };
}

export const layoutOf = (group: Group | undefined) => (group ? sceneOf(group)?.layout : undefined);
