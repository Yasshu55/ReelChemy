// The only place that chooses a model. Routes use this and never a vendor.
import type { WebEnv } from "../env";
import { type ApiProviderName, createApiProvider } from "./api-provider";
import { createLocalClient } from "./local-client";
import type { LlmProvider } from "./types";

export * from "./types";

/**
 * Null if no model is set up. The rest of the editor works without one.
 * `choice` counts only for the local tool, which has both of these.
 */
export function getLlmProvider(env: WebEnv, choice?: "sonnet" | "opus"): LlmProvider | null {
  const { LLM_PROVIDER: provider, LLM_MODEL: model, LLM_REASONING: reasoning } = env;
  if (!provider || !model) return null;
  // Never a fallback. It is used only if chosen, and throws outside development.
  if (provider === "local-cli") return createLocalClient(env, choice ? { model: choice } : {});
  const keys: Record<ApiProviderName, string | undefined> = {
    google: env.GEMINI_API_KEY,
    openrouter: env.OPENROUTER_API_KEY,
    cerebras: env.CEREBRAS_API_KEY,
    groq: env.GROQ_API_KEY,
    sarvam: env.SARVAM_API_KEY,
  };
  const apiKey = keys[provider];
  return apiKey ? createApiProvider({ provider, model, apiKey, reasoning }) : null;
}
