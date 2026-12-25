import { z } from "zod";

/** Accepts only a bare origin, so it can be compared exactly with `Origin`. */
const OriginSchema = z.string().refine(
  (value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && url.origin === value;
  },
  // Abort, so the object check below never parses a malformed URL.
  {
    abort: true,
    error: "must be an exact origin such as http://localhost:3000",
  },
);

const coordinate = z.string().regex(/^[\w-]{43}$/);
/** Strict, so a private `d` can never sit in the published set. */
const PublicJwkSchema = z.strictObject({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: coordinate,
  y: coordinate,
  kid: z.string().min(1),
  alg: z.literal("ES256"),
  use: z.literal("sig"),
});
export type PublicJwk = z.infer<typeof PublicJwkSchema>;
const PrivateJwkSchema = PublicJwkSchema.extend({ d: coordinate });
const JwksSchema = z.strictObject({ keys: z.array(PublicJwkSchema).min(1) });

function parseJson<T>(schema: z.ZodType<T>, text: string): T | null {
  try {
    return schema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
export const parsePrivateJwk = (text: string) =>
  parseJson(PrivateJwkSchema, text);
export const parsePublicJwks = (text: string) => parseJson(JwksSchema, text);

/** Errors must not repeat the value, because it contains the password. */
const DatabaseUrlSchema = z.string().refine(
  (value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return (
      /^postgres(ql)?:$/.test(url.protocol) &&
      url.hostname !== "" &&
      url.username !== "" &&
      url.password !== "" &&
      url.pathname.length > 1
    );
  },
  { error: "must be a postgresql:// connection string from Neon" },
);

const ApiKeySchema = z
  .string()
  .regex(/^[\x21-\x7e]{8,}$/, "must be a key without spaces")
  .optional();

/** Each model vendor, and the setting that holds its key. */
const LLM_KEYS = {
  google: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  cerebras: "CEREBRAS_API_KEY",
  groq: "GROQ_API_KEY",
  sarvam: "SARVAM_API_KEY",
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
} as const;

/** "server" is any OpenAI-compatible server, such as Ollama or LM Studio. */
const PROVIDERS = ["google", "openrouter", "cerebras", "groq", "sarvam", "openai", "anthropic", "server", "local-cli"] as const;
type Provider = (typeof PROVIDERS)[number];

const providerSchema = z.enum(PROVIDERS, {
  error: "must be google, openrouter, cerebras, groq, sarvam, openai, anthropic, server or local-cli",
});
const modelSchema = z
  .string()
  .regex(/^[\w./:~-]{1,100}$/, "must be a model name without spaces");
const reasoningSchema = z.enum(["none", "minimal", "low", "medium", "high"], {
  error: "must be none, minimal, low, medium or high",
});

const ModelEntrySchema = z.strictObject({
  id: z.string().regex(/^[\w.-]{1,40}$/),
  name: z.string().trim().min(1).max(60),
  provider: providerSchema,
  model: modelSchema,
  vision: z.boolean().optional(),
  reasoning: reasoningSchema.default("none"),
});
export type ModelEntry = z.infer<typeof ModelEntrySchema>;

/** Our own words for each field, so an error never repeats what was written. */
const ENTRY_RULES: Record<string, string> = {
  id: "must be 1 to 40 letters, digits, dots, hyphens or underscores",
  name: "must be 1 to 60 characters",
  provider: "must be google, openrouter, cerebras, groq, sarvam, openai, anthropic, server or local-cli",
  model: "must be a model name without spaces",
  vision: "must be true or false",
  reasoning: "must be none, minimal, low, medium or high",
};

const ModelListSchema = z.string().transform((text, ctx): ModelEntry[] => {
  const refuse = (message: string) => {
    ctx.addIssue({ code: "custom", message });
    return z.NEVER;
  };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("must be a JSON list");
  }
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) return refuse("must be a JSON list of 1 to 12 models");
  const list = z.array(ModelEntrySchema).safeParse(value);
  if (!list.success) {
    const [, index, field] = ["", ...(list.error.issues[0]?.path ?? [])];
    const rule = typeof field === "string" ? ENTRY_RULES[field] : undefined;
    return refuse(
      rule
        ? `entry ${Number(index) + 1} ${String(field)} ${rule}`
        : `entry ${Number(index) + 1} must be an object with only id, name, provider, model, vision and reasoning`,
    );
  }
  if (new Set(list.data.map(({ id }) => id)).size !== list.data.length) return refuse("needs a different id for each model");
  return list.data;
});

/** A server of the user. Its address may hold no sign-in and no query. */
const ServerUrlSchema = z.string().refine(
  (value) => {
    if (!URL.canParse(value)) return false;
    const { protocol, username, password, search, hash } = new URL(value);
    return /^https?:$/.test(protocol) && !username && !password && !search && !hash;
  },
  { abort: true, error: "must be a base URL such as http://localhost:11434/v1" },
);

/** Plain http stays on this computer, and only outside production. */
const isSafeUrl = (value: string, nodeEnv: string) => {
  const { protocol, hostname } = new URL(value);
  return protocol === "https:" || (nodeEnv !== "production" && ["localhost", "127.0.0.1"].includes(hostname));
};

const LANGFUSE = ["LANGFUSE_BASE_URL", "LANGFUSE_PROJECT_ID", "LANGFUSE_SECRET_KEY"] as const;

export const WebEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]),
    APP_ORIGIN: OriginSchema,
    DATABASE_URL: DatabaseUrlSchema,
    // Session tokens. `node scripts/auth-keys.ts` creates these.
    JWT_ISSUER: OriginSchema,
    JWT_AUDIENCE: z.string().regex(/^[\w.-]+$/, "must be a plain name"),
    JWT_ACTIVE_KID: z.string().regex(/^[\w-]+$/, "must be a plain key ID"),
    JWT_PRIVATE_KEY: z.string().refine((text) => parsePrivateJwk(text), {
      abort: true,
      error: "must be a private ES256 JWK",
    }),
    JWT_PUBLIC_KEYS: z.string().refine((text) => parsePublicJwks(text), {
      abort: true,
      error: "must be a set of public ES256 JWKs",
    }),
    // Encrypts the short-lived cookie that holds a login attempt.
    AUTH_COOKIE_SECRET: z
      .string()
      .regex(/^[\w-]{43}$/, "must be 32 bytes in base64url"),
    GOOGLE_CLIENT_ID: z
      .string()
      .regex(
        /^[\w-]+\.apps\.googleusercontent\.com$/,
        "must be a Google OAuth client ID",
      ),
    GOOGLE_CLIENT_SECRET: z
      .string()
      .regex(/^[\w-]{10,}$/, "must be a Google OAuth client secret"),
    // The media worker, and one signing key for each direction.
    WORKER_ORIGIN: OriginSchema,
    // Only for a cloud worker and a local web app. Where the worker can reach
    // this app, such as a tunnel. Without it, that is APP_ORIGIN.
    WORKER_CALLBACK_ORIGIN: OriginSchema.optional(),
    WORKER_DISPATCH_KEY: z
      .string()
      .regex(/^[\w-]{43}$/, "must be 32 bytes in base64url"),
    WORKER_CALLBACK_KEY: z
      .string()
      .regex(/^[\w-]{43}$/, "must be 32 bytes in base64url"),
    INGEST_DEADLINE_SECONDS: z.coerce
      .number("must be whole seconds")
      .int("must be whole seconds")
      .min(60, "must be at least 60")
      .max(3600, "must be at most 3600")
      .default(900),
    /** Includes waiting for exports that were started earlier. */
    RENDER_DEADLINE_SECONDS: z.coerce
      .number("must be whole seconds")
      .int("must be whole seconds")
      .min(60, "must be at least 60")
      .max(3600, "must be at most 3600")
      .default(1800),
    // Private bucket and an Object Read & Write key limited to it.
    R2_ACCOUNT_ID: z
      .string()
      .regex(/^[0-9a-f]{32}$/, "must be 32 lowercase hex characters"),
    R2_ACCESS_KEY_ID: z
      .string()
      .regex(/^[0-9a-f]{32}$/, "must be 32 lowercase hex characters"),
    R2_SECRET_ACCESS_KEY: z
      .string()
      .regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex characters"),
    R2_BUCKET: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "must be a bucket name"),
    // Who writes down the speech of new videos. Deepgram if it is not set.
    STT_PROVIDER: z.enum(["deepgram", "sarvam", "whisper"], { error: "must be deepgram, sarvam or whisper" }).optional(),
    // The model for prompt edits. Without one, only manual edits work.
    LLM_PROVIDER: providerSchema.optional(),
    LLM_MODEL: modelSchema.optional(),
    LLM_REASONING: reasoningSchema.default("none"),
    /** Whether the one model above can see pictures. */
    LLM_VISION: z.enum(["true", "false"], { error: "must be true or false" }).optional(),
    /** Several models to choose from. It wins over LLM_PROVIDER and LLM_MODEL. */
    LLM_MODELS: ModelListSchema.optional(),
    // For the provider "server".
    LLM_SERVER_URL: ServerUrlSchema.optional(),
    // Such servers often take any short word.
    LLM_SERVER_KEY: z.string().regex(/^[\x21-\x7e]+$/, "must be a key without spaces").optional(),
    // Development only. LLM_PROVIDER=local-cli needs the first one set to true.
    ALLOW_LOCAL_CLI_LLM: z.enum(["true", "false"], { error: "must be true or false" }).optional(),
    LOCAL_CLI_PORT: z.coerce.number("must be a port").int().min(1024).max(65535).default(4101),
    GEMINI_API_KEY: ApiKeySchema,
    OPENROUTER_API_KEY: ApiKeySchema,
    CEREBRAS_API_KEY: ApiKeySchema,
    GROQ_API_KEY: ApiKeySchema,
    SARVAM_API_KEY: ApiKeySchema,
    OPENAI_API_KEY: ApiKeySchema,
    ANTHROPIC_API_KEY: ApiKeySchema,
    // Clips for the automatic edit. Without it, only Wikimedia is searched.
    COVERR_API_KEY: ApiKeySchema,
    // Traces of the AI edits. All three or none.
    LANGFUSE_BASE_URL: OriginSchema.optional(),
    LANGFUSE_PROJECT_ID: z
      .string()
      .regex(/^[\w-]{1,100}$/, "must be a plain project ID")
      .optional(),
    LANGFUSE_SECRET_KEY: ApiKeySchema,
  })
  .superRefine((env, ctx) => {
    // The published set must be able to verify what the private key signs.
    const signing = parsePrivateJwk(env.JWT_PRIVATE_KEY);
    const published = parsePublicJwks(env.JWT_PUBLIC_KEYS)?.keys ?? [];
    const match = published.filter((key) => key.kid === env.JWT_ACTIVE_KID);
    if (signing?.kid !== env.JWT_ACTIVE_KID) {
      ctx.addIssue({
        code: "custom",
        path: ["JWT_PRIVATE_KEY"],
        message: "must have the active key ID",
      });
    }
    if (
      match.length !== 1 ||
      match[0]?.x !== signing?.x ||
      match[0]?.y !== signing?.y ||
      new Set(published.map((key) => key.kid)).size !== published.length
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["JWT_PUBLIC_KEYS"],
        message: "must include the active key once, with unique key IDs",
      });
    }

    /** The rules for one model, whichever way it was set. `at` names what is wrong. */
    const problems = (provider: Provider, model: string | undefined) => {
      const found: { at: "provider" | "model" | (typeof LLM_KEYS)[keyof typeof LLM_KEYS] | "LLM_SERVER_URL"; message?: string }[] = [];
      if (provider === "local-cli") {
        if (env.NODE_ENV !== "development") found.push({ at: "provider", message: "may be local-cli only in development" });
        if (env.ALLOW_LOCAL_CLI_LLM !== "true") found.push({ at: "provider", message: "local-cli needs ALLOW_LOCAL_CLI_LLM=true" });
      } else if (provider === "server") {
        if (env.LLM_SERVER_URL === undefined) found.push({ at: "LLM_SERVER_URL" });
      } else if (env[LLM_KEYS[provider]] === undefined) {
        found.push({ at: LLM_KEYS[provider] });
      }
      if (provider === "sarvam" && model !== undefined && model !== "sarvam-105b") {
        found.push({ at: "model", message: "must be sarvam-105b for Sarvam" });
      }
      return found;
    };
    const add = (name: string, message: string) => ctx.addIssue({ code: "custom", path: [name], message });
    if (env.LLM_MODELS) {
      env.LLM_MODELS.forEach(({ provider, model }, index) => {
        const entry = `entry ${index + 1}`;
        for (const { at, message } of problems(provider, model)) {
          // A missing setting is named itself.
          if (message === undefined) add(at, `needed for LLM_MODELS ${entry}`);
          else add("LLM_MODELS", `${entry} ${at}: ${message}`);
        }
      });
    } else if (env.LLM_PROVIDER) {
      const needed = `needed for LLM_PROVIDER=${env.LLM_PROVIDER}`;
      if (env.LLM_MODEL === undefined) add("LLM_MODEL", needed);
      for (const { at, message } of problems(env.LLM_PROVIDER, env.LLM_MODEL)) {
        add(at === "provider" ? "LLM_PROVIDER" : at === "model" ? "LLM_MODEL" : at, message ?? needed);
      }
    }
    if (env.LLM_SERVER_URL && !isSafeUrl(env.LLM_SERVER_URL, env.NODE_ENV)) {
      add("LLM_SERVER_URL", "must use https, or http://localhost in development");
    }

    const missing = LANGFUSE.filter((name) => env[name] === undefined);
    for (const name of missing.length < LANGFUSE.length ? missing : []) {
      ctx.addIssue({ code: "custom", path: [name], message: "needed for Langfuse" });
    }
    if (env.LANGFUSE_BASE_URL && !isSafeUrl(env.LANGFUSE_BASE_URL, env.NODE_ENV)) {
      add("LANGFUSE_BASE_URL", "must use https, or http://localhost in development");
    }

    if (env.WORKER_DISPATCH_KEY === env.WORKER_CALLBACK_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["WORKER_CALLBACK_KEY"],
        message: "must differ from WORKER_DISPATCH_KEY",
      });
    }
    const worker = new URL(env.WORKER_ORIGIN);
    if (
      worker.protocol !== "https:" &&
      (env.NODE_ENV === "production" || worker.hostname !== "127.0.0.1")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["WORKER_ORIGIN"],
        message: "must use https, or http://127.0.0.1 in development",
      });
    }

    if (env.WORKER_CALLBACK_ORIGIN?.startsWith("http:")) {
      ctx.addIssue({
        code: "custom",
        path: ["WORKER_CALLBACK_ORIGIN"],
        message: "must use https",
      });
    }

    const url = new URL(env.APP_ORIGIN);
    if (url.protocol === "https:") return;
    if (env.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["APP_ORIGIN"],
        message: "must use https in production",
      });
    } else if (url.hostname !== "localhost") {
      ctx.addIssue({
        code: "custom",
        path: ["APP_ORIGIN"],
        message: "may use plain http only on localhost",
      });
    }
  });

export type WebEnv = z.infer<typeof WebEnvSchema>;

/**
 * Validates the web process settings. Errors name the variable and the rule,
 * never the value, so they are safe to log.
 */
export function parseWebEnv(source: Record<string, string | undefined>): WebEnv {
  // `NAME=` in an env file means the setting is not set.
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== ""),
  );
  const result = WebEnvSchema.safeParse(present);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join(".");
    return present[name] === undefined
      ? `${name}: missing`
      : `${name}: ${issue.message}`;
  });
  throw new Error(`Invalid web settings:\n  ${problems.join("\n  ")}`);
}

let cached: WebEnv | undefined;

export function getEnv(): WebEnv {
  cached ??= parseWebEnv(process.env);
  return cached;
}
