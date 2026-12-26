// Talks to Wikimedia the way it asks of programs: with a name and a contact,
// one request after another, and longer waits after each refusal. See
// https://www.mediawiki.org/wiki/API:Etiquette and
// https://wikitech.wikimedia.org/wiki/Robot_policy.
import { z } from "zod";
import { log, seconds } from "./log";

const API = "https://commons.wikimedia.org/w/api.php";
const TIMEOUT_MS = 12_000;
const MAX_ATTEMPTS = 4;
/** Doubles with each attempt, if the answer names no time. */
const FIRST_WAIT_MS = 2_000;

/** Names the app and whom to ask about it. The worker sends the same. */
export const userAgent = (contact: string) => `ReelChemy/1.0 (${contact})`;

export interface Commons {
  /** The answer of the API, or null if there is none in time. */
  query(params: Record<string, string>): Promise<unknown>;
  /** One file, or null. The caller has checked the address. */
  file(address: string): Promise<Response | null>;
}

const ErrorSchema = z.object({ error: z.object({ code: z.string() }) });
/** Errors that go away by themselves. They come with status 200. */
const PASSES = /^(maxlag|ratelimited|readonly|cirrussearch-too-busy-error|internal_api_error.*)$/;

class NotNow {
  readonly code: string;
  constructor(code: string) {
    this.code = code;
  }
}

const waitOf = (response: Response | null) => {
  const text = response?.headers.get("retry-after") ?? "";
  if (/^\d+$/.test(text)) return Number(text) * 1_000;
  const until = Date.parse(text);
  return Number.isNaN(until) ? null : Math.max(0, until - Date.now());
};

/**
 * For the searches of one edit. After `until`, or once Wikimedia refuses for
 * good, every further call answers null at once, so an edit can never hang here.
 */
export function openCommons({ contact, until, send = fetch, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }: {
  contact: string;
  until: number;
  send?: typeof fetch;
  pause?: (ms: number) => Promise<void>;
}): Commons {
  let isOver = false;
  let last: Promise<unknown> = Promise.resolve();

  /** `read` returns a NotNow for an answer that only means "ask again later". */
  async function ask<T>(address: string, read: (response: Response) => Promise<T | NotNow>, retries: (status: number) => boolean): Promise<T | null> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS && !isOver; attempt += 1) {
      const left = until - Date.now();
      if (left <= 0) break;
      let response: Response | null = null;
      let reason = "no connection";
      try {
        response = await send(address, {
          headers: { "user-agent": userAgent(contact) },
          redirect: "manual",
          signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, left)),
        });
        reason = `status ${response.status}`;
        if (response.status === 200) {
          reason = "the answer could not be read";
          const answer = await read(response);
          if (!(answer instanceof NotNow)) return answer;
          reason = answer.code;
        } else {
          await response.body?.cancel();
          if (!retries(response.status)) return null;
        }
      } catch {
        // No connection, or no answer in time.
      }
      const wait = Math.max(waitOf(response) ?? 0, FIRST_WAIT_MS * 2 ** attempt);
      if (attempt + 1 >= MAX_ATTEMPTS || Date.now() + wait >= until) {
        log("wikimedia", `refused (${reason}), giving up for this edit`);
        break;
      }
      log("wikimedia", `refused (${reason}), trying again in ${seconds(wait)}`);
      await pause(wait);
    }
    // Asking for the next clip would only add to the load.
    isOver = true;
    return null;
  }

  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = last.then(work);
    last = next.catch(() => undefined);
    return next;
  };

  return {
    query: (params) =>
      inTurn(() =>
        ask<unknown>(`${API}?${new URLSearchParams({ action: "query", format: "json", formatversion: "2", maxlag: "5", ...params })}`, async (response) => {
          const answer: unknown = await response.json();
          const code = ErrorSchema.safeParse(answer).data?.error.code;
          return code === undefined ? answer : PASSES.test(code) ? new NotNow(code) : null;
        }, (status) => status === 429 || status >= 500),
      ),
    file: (address) => 
      // One small picture that cannot be made says nothing about the others.
      inTurn(() => ask(address, async (response) => response, (status) => status === 429 || status === 503)),
  };
}
