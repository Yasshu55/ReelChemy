// Short lines that say what a job is doing. The same rules as in the web app's
// log.ts: never a key, a signed address, a transcript or the message of an error.

type Area = "clip" | "ingest" | "job" | "render" | "speech";

export function log(area: Area, message: string): void {
  console.log(`${new Date().toISOString().slice(11, 19)} [${area}] ${message}`);
}

/** Such as "2.4 s". */
export const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
export const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;
