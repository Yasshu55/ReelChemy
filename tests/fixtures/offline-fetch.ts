// Loaded into every process of the offline browser test. Sends each request for
// an outside service to the stand-in on this machine, and refuses the rest.
export const STAND_IN = "http://127.0.0.1:4199";

const OUTSIDE = [
  /\.r2\.cloudflarestorage\.com$/,
  /(^|\.)offline\.example$/, // the database, Sarvam's storage and Langfuse
  /^api\.deepgram\.com$/,
  /^api\.sarvam\.ai$/,
  /^api\.openai\.com$/,
];
const direct = globalThis.fetch;

const routed: typeof fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (["localhost", "127.0.0.1"].includes(url.hostname)) return direct(input, init);
  if (!OUTSIDE.some((host) => host.test(url.hostname))) {
    throw new Error(`offline test tried to reach ${url.hostname}`);
  }
  return direct(`${STAND_IN}/${url.hostname}${url.pathname}${url.search}`, init);
};
// Assigning to globalThis.fetch directly crashes TypeScript 6.0.3 here.
Object.assign(globalThis, { fetch: routed });
