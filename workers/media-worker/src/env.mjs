import { z } from "zod";

const keySchema = z
  .string()
  .regex(/^[\w-]{43}$/, "must be 32 bytes in base64url");

/** @param {string} value */
function isExactOrigin(value) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return /^https?:$/.test(url.protocol) && url.origin === value;
}

export const WorkerEnvSchema = z.object({
  // Unset means production, so development-only features stay off by default.
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  FFMPEG_PATH: z.string().default("ffmpeg"),
  FFPROBE_PATH: z.string().default("ffprobe"),
  // Chrome Headless Shell for exports. Unset, Remotion downloads its own once.
  RENDER_BROWSER_PATH: z.string().optional(),
  // Optional, so one speech provider is enough. Each project names its own, and
  // a job fails with a clear code if that provider has no key.
  DEEPGRAM_API_KEY: z
    .string()
    .regex(/^[\w-]{20,}$/, "must be a Deepgram API key")
    .optional(),
  SARVAM_API_KEY: z
    .string()
    .regex(/^[\w-]{20,}$/, "must be a Sarvam API key")
    .optional(),
  // Uploads may be downloaded only from this bucket. These are not secrets.
  R2_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/, "must be 32 lowercase hex characters"),
  R2_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "must be a bucket name"),
  // The web app. Results are sent only to this origin.
  APP_ORIGIN: z.string().refine(isExactOrigin, "must be an exact origin"),
  WORKER_PORT: z.coerce.number("must be a port").int().min(1024).max(65535).default(4100),
  // Development only. See dev/local-cli.mjs.
  ALLOW_LOCAL_CLI_LLM: z.enum(["true", "false"], "must be true or false").optional(),
  LOCAL_CLI_PATH: z.string().optional(),
  LOCAL_CLI_PORT: z.coerce.number("must be a port").int().min(1024).max(65535).default(4101),
  // One key per direction. The web app has the same two.
  WORKER_DISPATCH_KEY: keySchema,
  WORKER_CALLBACK_KEY: keySchema,
}).refine((env) => env.WORKER_DISPATCH_KEY !== env.WORKER_CALLBACK_KEY, {
  path: ["WORKER_CALLBACK_KEY"],
  error: "must differ from WORKER_DISPATCH_KEY",
});

/** @typedef {z.infer<typeof WorkerEnvSchema>} WorkerEnv */

/**
 * Validates the worker process settings. Errors name the variable and the
 * rule, never the value, so they are safe to log.
 *
 * @param {Record<string, string | undefined>} source
 * @returns {WorkerEnv}
 */
export function parseWorkerEnv(source) {
  // `NAME=` in an env file means the setting is not set.
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== ""),
  );
  const result = WorkerEnvSchema.safeParse(present);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join(".");
    return present[name] === undefined
      ? `${name}: missing`
      : `${name}: ${issue.message}`;
  });
  throw new Error(`Invalid worker settings:\n  ${problems.join("\n  ")}`);
}
