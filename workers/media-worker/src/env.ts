import path from "node:path";
import { z } from "zod";

const keySchema = z
  .string()
  .regex(/^[\w-]{43}$/, "must be 32 bytes in base64url");

function isExactOrigin(value: string) {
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
  // How many pages draw at once. Unset, Remotion uses half of the processors it
  // sees, which in a container are those of the whole machine.
  RENDER_CONCURRENCY: z.coerce.number("must be a number").int().min(1).max(32).optional(),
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
  // Each project names its provider. "whisper" here also checks at start that
  // Whisper can run on this machine.
  STT_PROVIDER: z.enum(["deepgram", "sarvam", "whisper"], "must be deepgram, sarvam or whisper").optional(),
  // The ggml model file for Whisper. It is read from this machine only.
  WHISPER_MODEL: z.string().refine((file) => path.isAbsolute(file), "must be an absolute path").optional(),
  // Unset, Whisper detects the language, anew for each 30 s.
  WHISPER_LANGUAGE: z.string().regex(/^(auto|[a-z]{2,3})$/, "must be auto or a language code such as hi").optional(),
  // Unset means false.
  WHISPER_GPU: z.enum(["true", "false"], "must be true or false").optional(),
  // An FFmpeg only for Whisper. The container has one. Unset means FFMPEG_PATH.
  WHISPER_FFMPEG_PATH: z.string().optional(),
  // Unset, FFmpeg starts one thread for each processor it sees, which in a
  // container are those of the whole machine.
  WHISPER_THREADS: z.coerce.number("must be a number").int().min(1).max(64).optional(),
  // Uploads may be downloaded only from this bucket. These are not secrets.
  R2_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/, "must be 32 lowercase hex characters"),
  R2_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "must be a bucket name"),
  // The web app. Results are sent only to this origin.
  APP_ORIGIN: z.string().refine(isExactOrigin, "must be an exact origin"),
  WORKER_PORT: z.coerce.number("must be a port").int().min(1024).max(65535).default(4100),
  // Development only. See dev/local-cli.ts.
  ALLOW_LOCAL_CLI_LLM: z.enum(["true", "false"], "must be true or false").optional(),
  LOCAL_CLI_PATH: z.string().optional(),
  LOCAL_CLI_PORT: z.coerce.number("must be a port").int().min(1024).max(65535).default(4101),
  // One key per direction. The web app has the same two.
  WORKER_DISPATCH_KEY: keySchema,
  WORKER_CALLBACK_KEY: keySchema,
}).refine((env) => env.WORKER_DISPATCH_KEY !== env.WORKER_CALLBACK_KEY, {
  path: ["WORKER_CALLBACK_KEY"],
  error: "must differ from WORKER_DISPATCH_KEY",
}).refine((env) => env.STT_PROVIDER !== "whisper" || env.WHISPER_MODEL !== undefined, {
  path: ["WHISPER_MODEL"],
  error: "is required with STT_PROVIDER=whisper",
});

/** In the cloud, nothing meant for development may be set. */
const CloudEnvSchema = WorkerEnvSchema.superRefine((env, context) => {
  const refuse = (name: string, message: string) =>
    context.addIssue({ code: "custom", path: [name], message });
  if (env.NODE_ENV !== "production") refuse("NODE_ENV", "must be production");
  if (!env.APP_ORIGIN.startsWith("https://")) refuse("APP_ORIGIN", "must use https");
  if (env.ALLOW_LOCAL_CLI_LLM === "true") refuse("ALLOW_LOCAL_CLI_LLM", "is for development only");
  if (env.WHISPER_GPU === "true") refuse("WHISPER_GPU", "must not be true, because the container has no GPU");
});

export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

/**
 * Validates the worker process settings. Errors name the variable and the
 * rule, never the value, so they are safe to log.
 */
export function parseWorkerEnv(
  source: Record<string, string | undefined>,
  schema: z.ZodType<WorkerEnv> = WorkerEnvSchema,
): WorkerEnv {
  // `NAME=` in an env file means the setting is not set.
  const present = Object.fromEntries(
    Object.entries(source).filter(([, value]) => value !== ""),
  );
  const result = schema.safeParse(present);
  if (result.success) return result.data;
  const problems = result.error.issues.map((issue) => {
    const name = issue.path.join(".");
    return present[name] === undefined
      ? `${name}: missing`
      : `${name}: ${issue.message}`;
  });
  throw new Error(`Invalid worker settings:\n  ${problems.join("\n  ")}`);
}

export const parseCloudEnv = (
  source: Record<string, string | undefined>,
) => parseWorkerEnv(source, CloudEnvSchema);
