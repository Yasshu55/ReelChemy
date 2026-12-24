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
} as const;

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
    // The model for prompt edits. Without one, only manual edits work.
    LLM_PROVIDER: z
      .enum(["google", "openrouter", "cerebras", "groq", "sarvam", "local-cli"], {
        error: "must be google, openrouter, cerebras, groq, sarvam or local-cli",
      })
      .optional(),
    LLM_MODEL: z
      .string()
      .regex(/^[\w./:~-]{1,100}$/, "must be a model name without spaces")
      .optional(),
    LLM_REASONING: z
      .enum(["none", "minimal", "low", "medium", "high"], {
        error: "must be none, minimal, low, medium or high",
      })
      .default("none"),
    // Development only. LLM_PROVIDER=local-cli needs the first one set to true.
    ALLOW_LOCAL_CLI_LLM: z.enum(["true", "false"], { error: "must be true or false" }).optional(),
    LOCAL_CLI_PORT: z.coerce.number("must be a port").int().min(1024).max(65535).default(4101),
    GEMINI_API_KEY: ApiKeySchema,
    OPENROUTER_API_KEY: ApiKeySchema,
    CEREBRAS_API_KEY: ApiKeySchema,
    GROQ_API_KEY: ApiKeySchema,
    SARVAM_API_KEY: ApiKeySchema,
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

    if (env.LLM_PROVIDER) {
      const local = env.LLM_PROVIDER === "local-cli";
      if (local && env.NODE_ENV !== "development") {
        ctx.addIssue({
          code: "custom",
          path: ["LLM_PROVIDER"],
          message: "may be local-cli only in development",
        });
      }
      if (local && env.ALLOW_LOCAL_CLI_LLM !== "true") {
        ctx.addIssue({
          code: "custom",
          path: ["LLM_PROVIDER"],
          message: "local-cli needs ALLOW_LOCAL_CLI_LLM=true",
        });
      }
      const key = env.LLM_PROVIDER === "local-cli" ? null : LLM_KEYS[env.LLM_PROVIDER];
      for (const name of key ? (["LLM_MODEL", key] as const) : (["LLM_MODEL"] as const)) {
        if (env[name] !== undefined) continue;
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: `needed for LLM_PROVIDER=${env.LLM_PROVIDER}`,
        });
      }
      if (env.LLM_PROVIDER === "sarvam" && env.LLM_MODEL && env.LLM_MODEL !== "sarvam-105b") {
        ctx.addIssue({
          code: "custom",
          path: ["LLM_MODEL"],
          message: "must be sarvam-105b for Sarvam",
        });
      }
    }

    const missing = LANGFUSE.filter((name) => env[name] === undefined);
    for (const name of missing.length < LANGFUSE.length ? missing : []) {
      ctx.addIssue({ code: "custom", path: [name], message: "needed for Langfuse" });
    }
    if (env.LANGFUSE_BASE_URL) {
      const { protocol, hostname } = new URL(env.LANGFUSE_BASE_URL);
      if (
        protocol !== "https:" &&
        (env.NODE_ENV === "production" || !["localhost", "127.0.0.1"].includes(hostname))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["LANGFUSE_BASE_URL"],
          message: "must use https, or http://localhost in development",
        });
      }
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
