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

export const WebEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]),
    APP_ORIGIN: OriginSchema,
    DATABASE_URL: DatabaseUrlSchema,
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
  })
  .superRefine((env, ctx) => {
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
