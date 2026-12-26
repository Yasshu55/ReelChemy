// The only place that chooses a model. Routes use this and never a vendor.
import type { ModelEntry, WebEnv } from "../env";
import { createAnthropicProvider } from "./anthropic-provider";
import { createApiProvider } from "./api-provider";
import { createLocalClient } from "./local-client";
import type { LlmProvider } from "./types";

export * from "./types";

/** What a browser may know about a model. */
export interface ModelChoice {
  id: string;
  name: string;
}

/** What the Claude providers offer if no model is named. The first is the default. */
const CLAUDE = [
  { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
  { id: "claude-opus-5-6", name: "Claude Opus 5.6" },
];

/** The models of the settings. The first one is the default. */
function configured(env: WebEnv): ModelEntry[] {
  const { LLM_MODELS: list, LLM_PROVIDER: provider, LLM_MODEL: model, LLM_REASONING: reasoning, LLM_VISION: sees } = env;
  if (list) return list;
  if (!provider) return [];
  const isClaude = provider === "anthropic" || provider === "local-cli";
  const known = CLAUDE.find(({ id }) => id === model);
  const offered = model ? [{ id: model, name: known?.name ?? model.slice(0, 60) }] : isClaude ? CLAUDE : [];
  const vision = sees ? { vision: sees === "true" } : {};
  return offered.map(({ id, name }) => ({ id, name, provider, model: id, reasoning, ...vision }));
}

export const listModels = (env: WebEnv): ModelChoice[] => configured(env).map(({ id, name }) => ({ id, name }));

/**
 * Null if no model is set up. The rest of the editor works without one. A
 * choice that is unknown, or no longer set up, gets the default.
 */
export function getLlmProvider(env: WebEnv, choiceId?: string): LlmProvider | null {
  const models = configured(env);
  const chosen = models.find(({ id }) => id === choiceId) ?? models[0];
  if (!chosen) return null;
  const { provider, model, reasoning, vision } = chosen;
  const sees = vision === undefined ? {} : { vision };
  // Never a fallback. It is used only if chosen, and throws outside development.
  if (provider === "local-cli") {
    const client = createLocalClient(env, { model, reasoning });
    return vision === false ? { ...client, canSee: false } : client;
  }
  const keys: Record<typeof provider, string | undefined> = {
    anthropic: env.ANTHROPIC_API_KEY,
    openai: env.OPENAI_API_KEY,
    google: env.GEMINI_API_KEY,
  };
  const apiKey = keys[provider];
  if (!apiKey) return null;
  return provider === "anthropic"
    ? createAnthropicProvider({ model, apiKey, reasoning, ...sees })
    : createApiProvider({ provider, model, apiKey, reasoning, ...sees });
}
