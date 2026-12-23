import { z } from "zod";

export const WorkerEnvSchema = z.object({
  // Unset means production, so development-only features stay off by default.
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  FFMPEG_PATH: z.string().default("ffmpeg"),
  FFPROBE_PATH: z.string().default("ffprobe"),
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
