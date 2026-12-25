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

/** The names of the models that the local tool knows by a short word. */
const CLAUDE: Record<string, string> = { sonnet: "Claude Sonnet", opus: "Claude Opus", haiku: "Claude Haiku" };

/** The models of the settings. The first one is the default. */
function configured(env: WebEnv): ModelEntry[] {
  const { LLM_MODELS: list, LLM_PROVIDER: provider, LLM_MODEL: model, LLM_REASONING: reasoning, LLM_VISION: sees } = env;
  if (list) return list;
  if (!provider || !model) return [];
  const main: ModelEntry = { id: model, name: model.slice(0, 60), provider, model, reasoning, ...(sees ? { vision: sees === "true" } : {}) };
  if (provider !== "local-cli") return [main];
  // The local tool has these two as well.
  return [...new Set([model, "sonnet", "opus"])].map((id) => ({
    ...(id === model ? main : { id, provider, model: id, reasoning }),
    name: CLAUDE[id] ?? id.slice(0, 60),
  }));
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
    const client = createLocalClient(env, { model });
    return vision === false ? { ...client, canSee: false } : client;
  }
  if (provider === "server") {
    return env.LLM_SERVER_URL
      ? createApiProvider({ provider, model, reasoning, ...sees, apiKey: env.LLM_SERVER_KEY, baseURL: env.LLM_SERVER_URL })
      : null;
  }
  const keys: Record<typeof provider, string | undefined> = {
    google: env.GEMINI_API_KEY,
    openrouter: env.OPENROUTER_API_KEY,
    cerebras: env.CEREBRAS_API_KEY,
    groq: env.GROQ_API_KEY,
    sarvam: env.SARVAM_API_KEY,
    openai: env.OPENAI_API_KEY,
    anthropic: env.ANTHROPIC_API_KEY,
  };
  const apiKey = keys[provider];
  if (!apiKey) return null;
  return provider === "anthropic"
    ? createAnthropicProvider({ model, apiKey, reasoning, ...sees })
    : createApiProvider({ provider, model, apiKey, reasoning, ...sees });
}
