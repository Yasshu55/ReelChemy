// Sends every change of the editor to the server, one at a time, and holds
// what the server saved last. The browser never edits the EDL itself.
import type { EdlOperation } from "@reelchemy/edl";
import type { EditState } from "../db/versions";
import { readProject } from "./project-client";

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface EditorSnapshot {
  saved: EditState;
  /** Changes sent or waiting to be sent. */
  pending: number;
  /** Why the last change was not saved. */
  problem: string | null;
}

const MESSAGES: Record<string, string> = {
  stale_version:
    "This project was changed somewhere else. You now see the latest version. Your last change was not saved.",
  zero_frames: "That would remove the whole video.",
  media_expired: "This video was deleted after 7 days and cannot be edited.",
  not_found: "This project does not exist any more.",
  unauthenticated: "Your session ended. Please sign in again.",
};
const FALLBACK = "The change was not saved. Please try again.";
const RETRY_DELAY_MS = 1_000;

interface Options {
  apiFetch: ApiFetch;
  projectId: string;
  initial: EditState;
  /** Tests replace this. */
  wait?: (ms: number) => Promise<unknown>;
}

export function createEditStore({
  apiFetch,
  projectId,
  initial,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: Options) {
  let snapshot: EditorSnapshot = { saved: initial, pending: 0, problem: null };
  const listeners = new Set<() => void>();
  let queue = Promise.resolve();
  let failures = 0;
  const update = (changes: Partial<EditorSnapshot>) => {
    snapshot = { ...snapshot, ...changes };
    for (const listener of listeners) listener();
  };

  /** Repeats a request that got no usable answer. The server handles it once. */
  async function post(action: string, body: string): Promise<Response> {
    const send = () =>
      apiFetch(`/api/projects/${projectId}/edl/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
    const first = await send().catch(() => null);
    if (first && first.status < 500) return first;
    await wait(RETRY_DELAY_MS);
    return send();
  }

  async function send(action: string, extra: object): Promise<string | null> {
    try {
      const response = await post(
        action,
        JSON.stringify({
          requestId: crypto.randomUUID(),
          expectedVersionId: snapshot.saved.current.versionId,
          ...extra,
        }),
      );
      if (response.ok) {
        update({ saved: (await response.json()) as EditState });
        return null;
      }
      const { error = "" } = (await response.json()) as { error?: string };
      return error;
    } catch {
      return "failed";
    }
  }

  function enqueue(action: string, extra: object = {}): Promise<void> {
    const madeAfter = failures;
    update({ pending: snapshot.pending + 1, problem: null });
    queue = queue.then(async () => {
      // A failed change drops those behind it, which were made on top of it.
      let error = madeAfter === failures ? await send(action, extra) : null;
      if (error !== null) {
        failures += 1;
        // Shows what is really saved, whatever went wrong.
        const result = await readProject(apiFetch, projectId);
        if (result.ok) {
          const { current, canUndo, canRedo } = result.project;
          if (current) update({ saved: { current, canUndo, canRedo } });
        }
        // Another tab already did the same undo or redo.
        if (error === "nothing_to_change") error = null;
      }
      update({
        pending: snapshot.pending - 1,
        ...(error === null ? {} : { problem: MESSAGES[error] ?? FALLBACK }),
      });
    });
    return queue;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Each promise ends once the change is saved or refused. */
    edit: (summary: string, ...operations: EdlOperation[]) =>
      enqueue("manual", { patch: { summary, operations } }),
    undo: () => enqueue("undo"),
    redo: () => enqueue("redo"),
    dismiss: () => update({ problem: null }),
  };
}
export type EditStore = ReturnType<typeof createEditStore>;
