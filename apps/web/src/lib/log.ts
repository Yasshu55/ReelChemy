// Short lines that say what the server is doing, for whoever runs it. They end
// in the log of the host, so never put a key, a signed address, a prompt, a
// transcript or anything else that a user or a model wrote into one.

type Area = "ai" | "edit" | "ingest" | "wikimedia" | "worker";

export function log(area: Area, message: string): void {
  console.log(`${new Date().toISOString().slice(11, 19)} [${area}] ${message}`);
}

/** Such as "2.4 s". */
export const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;
/** The start of an ID. Enough to find lines that belong together. */
export const short = (id: string) => id.slice(0, 8);
export const count = (amount: number, thing: string) => `${amount} ${thing}${amount === 1 ? "" : "s"}`;
