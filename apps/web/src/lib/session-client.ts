/** The part of `navigator.locks` used here. */
interface SessionLocks {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

interface Dependencies {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  locks: SessionLocks;
}

const LOCK_NAME = "reelchemy-session";

/**
 * Two refreshes sending the same cookie look like token theft and end the
 * session. The lock spans all tabs, so each refresh starts only after the
 * previous one has stored its new cookie.
 */
export function createSessionClient({ fetch, locks }: Dependencies) {
  let pending: Promise<boolean> | null = null;

  const post = (path: string) =>
    locks.request(LOCK_NAME, async () => {
      const response = await fetch(path, { method: "POST" });
      return response.ok;
    });

  /** Resolves to false when the user must log in again. */
  function refresh(): Promise<boolean> {
    pending ??= post("/api/auth/refresh").finally(() => {
      pending = null;
    });
    return pending;
  }

  return {
    refresh,
    logout: () => post("/api/auth/logout"),
    /** Refreshes and retries once on 401. The body must not be a stream. */
    async apiFetch(input: string, init?: RequestInit): Promise<Response> {
      const response = await fetch(input, init);
      if (response.status !== 401 || !(await refresh())) return response;
      return fetch(input, init);
    },
  };
}

let shared: ReturnType<typeof createSessionClient> | undefined;

/** Browser only. Call it from effects and event handlers. */
export function sessionClient() {
  shared ??= createSessionClient({
    fetch: (input, init) => window.fetch(input, init),
    locks: {
      request: (name, callback) => navigator.locks.request(name, callback),
    },
  });
  return shared;
}
