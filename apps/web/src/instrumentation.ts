import { getEnv } from "./lib/env";

/** Next.js calls this once when the server starts. Bad settings stop it. */
export function register(): void {
  getEnv();
}
