import { z } from "zod";
// With its ending, because scripts/doctor.ts loads this file without a bundler.
import { DEFAULT_REASONING, EFFORTS_OF, REASONING_LEVELS, type ReasoningLevel } from "./llm/effort.ts";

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
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
} as const;

/** "local-cli" is Claude Code on this computer, for development. */
const PROVIDERS = ["anthropic", "openai", "google", "local-cli"] as const;
type Provider = (typeof PROVIDERS)[number];

const providerSchema = z.enum(PROVIDERS, {
  error: "must be anthropic, openai, google or local-cli",
});
const modelSchema = z
  .string()
  .regex(/^[\w./:~-]{1,100}$/, "must be a model name without spaces");
const reasoningSchema = z.enum(REASONING_LEVELS, {
  error: "must be none, minimal, low, medium, high, xhigh or max",
});

const ModelEntrySchema = z.strictObject({
  id: z.string().regex(/^[\w.-]{1,40}$/),
  name: z.string().trim().min(1).max(60),
  provider: providerSchema,
  model: modelSchema,
  vision: z.boolean().optional(),
  reasoning: reasoningSchema.default(DEFAULT_REASONING),
});
export type ModelEntry = z.infer<typeof ModelEntrySchema>;

/** Our own words for each field, so an error never repeats what was written. */
const ENTRY_RULES: Record<string, string> = {
  id: "must be 1 to 40 letters, digits, dots, hyphens or underscores",
  name: "must be 1 to 60 characters",
  provider: "must be anthropic, openai, google or local-cli",
  model: "must be a model name without spaces",
  vision: "must be true or false",
  reasoning: "must be none, minimal, low, medium, high, xhigh or max",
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

/** Plain http stays on this computer, and only outside production. */
const isSafeUrl = (value: string, nodeEnv: string) => {
  const { protocol, hostname } = new URL(value);
  return protocol === "https:" || (nodeEnv !== "production" && ["localhost", "127.0.0.1"].includes(hostname));
};

export const STT_PROVIDERS = ["deepgram", "sarvam", "whisper"] as const;
export type SpeechProvider = (typeof STT_PROVIDERS)[number];

const SttListSchema = z
  .string()
  .regex(/^(deepgram|sarvam|whisper)(\s*,\s*(deepgram|sarvam|whisper))*$/, "must be a list such as deepgram,whisper")
  .transform((text) => STT_PROVIDERS.filter((name) => text.includes(name)));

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
    STT_PROVIDER: z.enum(STT_PROVIDERS, { error: "must be deepgram, sarvam or whisper" }).optional(),
    // Whom the worker is set up for, such as "deepgram,whisper". The user can
    // choose among them for each video. The keys stay with the worker.
    STT_PROVIDERS: SttListSchema.optional(),
    // The model for prompt edits. Without one, only manual edits work.
    LLM_PROVIDER: providerSchema.optional(),
    /** Without it, anthropic and local-cli offer Sonnet and Opus. */
    LLM_MODEL: modelSchema.optional(),
    LLM_REASONING: reasoningSchema.default(DEFAULT_REASONING),
    /** Whether the one model above can see pictures. */
    LLM_VISION: z.enum(["true", "false"], { error: "must be true or false" }).optional(),
    /** Several models to choose from. It wins over LLM_PROVIDER and LLM_MODEL. */
    LLM_MODELS: ModelListSchema.optional(),
    // Development only. LLM_PROVIDER=local-cli needs the first one set to true.
    ALLOW_LOCAL_CLI_LLM: z.enum(["true", "false"], { error: "must be true or false" }).optional(),
    LOCAL_CLI_PORT: z.coerce.number("must be a port").int().min(1024).max(65535).default(4101),
    ANTHROPIC_API_KEY: ApiKeySchema,
    OPENAI_API_KEY: ApiKeySchema,
    GEMINI_API_KEY: ApiKeySchema,
    // Whom Wikimedia can ask about this app: an email address or a page. It is
    // sent with each search and download. Without it there is no search.
    WIKIMEDIA_CONTACT: z
      .string()
      .max(200)
      .regex(/^([\w.+-]+@[\w-]+(\.[\w-]+)+|https:\/\/[\w.~:/?#@!$&*+,;=%-]+)$/, "must be an email address or an https address")
      .optional(),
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
    const problems = (provider: Provider, reasoning: ReasoningLevel) => {
      const found: { at: "provider" | "reasoning" | (typeof LLM_KEYS)[keyof typeof LLM_KEYS]; message?: string }[] = [];
      if (provider === "local-cli") {
        if (env.NODE_ENV !== "development") found.push({ at: "provider", message: "may be local-cli only in development" });
        if (env.ALLOW_LOCAL_CLI_LLM !== "true") found.push({ at: "provider", message: "local-cli needs ALLOW_LOCAL_CLI_LLM=true" });
      } else if (env[LLM_KEYS[provider]] === undefined) {
        found.push({ at: LLM_KEYS[provider] });
      }
      if (!EFFORTS_OF[provider].includes(reasoning)) {
        found.push({ at: "reasoning", message: `must be one of ${EFFORTS_OF[provider].join(", ")} for ${provider}` });
      }
      return found;
    };
    const add = (name: string, message: string) => ctx.addIssue({ code: "custom", path: [name], message });
    if (env.LLM_MODELS) {
      env.LLM_MODELS.forEach(({ provider, reasoning }, index) => {
        const entry = `entry ${index + 1}`;
        for (const { at, message } of problems(provider, reasoning)) {
          // A missing setting is named itself.
          if (message === undefined) add(at, `needed for LLM_MODELS ${entry}`);
          else add("LLM_MODELS", `${entry} ${at}: ${message}`);
        }
      });
    } else if (env.LLM_PROVIDER) {
      const needed = `needed for LLM_PROVIDER=${env.LLM_PROVIDER}`;
      // The Claude providers have two models of their own to offer.
      if (env.LLM_MODEL === undefined && ["openai", "google"].includes(env.LLM_PROVIDER)) add("LLM_MODEL", needed);
      for (const { at, message } of problems(env.LLM_PROVIDER, env.LLM_REASONING)) {
        add(at === "provider" ? "LLM_PROVIDER" : at === "reasoning" ? "LLM_REASONING" : at, message ?? needed);
      }
    }

    if (env.STT_PROVIDERS && !env.STT_PROVIDERS.includes(env.STT_PROVIDER ?? "deepgram")) {
      add("STT_PROVIDERS", "must include the default, which is STT_PROVIDER or deepgram");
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
