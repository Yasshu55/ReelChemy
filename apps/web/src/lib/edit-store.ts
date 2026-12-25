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
  /** The AI is working on a request, or it waits for its turn. */
  asking: boolean;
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

const NOT_CHANGED = "The video was not changed.";
const AI_MESSAGES: Record<string, string> = {
  stale_version: `This project was changed somewhere else. You now see the latest version. ${NOT_CHANGED}`,
  zero_frames: `That would remove the whole video. ${NOT_CHANGED}`,
  rate_limited: "You have made many AI edits in a short time. Please wait a few minutes.",
  ai_not_configured: "AI edits are not set up here. You can still use the controls below.",
  llm_timeout: `The AI took too long. ${NOT_CHANGED} Please try again.`,
  no_ideas: `The AI found no graphic that fits there. ${NOT_CHANGED} Please say what it should show.`,
  invalid_scene: `The new graphic does not fit there. ${NOT_CHANGED} Please name another moment.`,
  llm_limited: `The AI service has reached its limit. ${NOT_CHANGED} Please try again later.`,
  llm_filtered: `The AI service refused this request. ${NOT_CHANGED} Please word it differently.`,
};
const AI_FALLBACK = `The AI could not do that. ${NOT_CHANGED} Please try again.`;
/** After a lost answer, looks this often whether the edit was still saved. */
const LOST_CHECKS = 15;
const LOST_CHECK_MS = 2_000;

export type AiReply =
  /** The model's own words. Show them as plain text. */
  | { ok: true; summary: string; versionId: string }
  | { ok: false; message: string };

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
  let snapshot: EditorSnapshot = {
    saved: initial,
    pending: 0,
    asking: false,
    problem: null,
  };
  const listeners = new Set<() => void>();
  let queue = Promise.resolve();
  let failures = 0;
  const update = (changes: Partial<EditorSnapshot>) => {
    snapshot = { ...snapshot, ...changes };
    for (const listener of listeners) listener();
  };

  const request = (action: string, body: string) =>
    apiFetch(`/api/projects/${projectId}/edl/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });

  /** Repeats a request that got no usable answer. The server handles it once. */
  async function post(action: string, body: string): Promise<Response> {
    const first = await request(action, body).catch(() => null);
    if (first && first.status < 500) return first;
    await wait(RETRY_DELAY_MS);
    return request(action, body);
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

  /** Shows what is really saved. Returns false if that could not be read. */
  async function reload(): Promise<boolean> {
    const result = await readProject(apiFetch, projectId);
    if (!result.ok) return false;
    const { current, project } = result;
    update({ saved: { current, canUndo: project.canUndo, canRedo: project.canRedo } });
    return true;
  }

  /**
   * Each request ID reaches the model once, so asking again with the same one
   * is free. It only finds out what became of the first.
   */
  async function sendPrompt(prompt: string): Promise<AiReply> {
    const base = snapshot.saved.current.versionId;
    const body = JSON.stringify({
      requestId: crypto.randomUUID(),
      expectedVersionId: base,
      prompt,
    });
    const ask = async () => {
      try {
        const response = await request("prompt", body);
        const answer = (await response.json()) as Partial<EditState> & {
          error?: string;
          summary?: string;
        };
        return { ok: response.ok, ...answer };
      } catch {
        return { ok: false, error: "lost" };
      }
    };
    const lost = ({ ok, error = "lost" }: { ok: boolean; error?: string }) =>
      !ok && (error === "lost" || error === "already_requested");

    let answer: Awaited<ReturnType<typeof ask>> = await ask();
    if (lost(answer)) {
      await wait(RETRY_DELAY_MS);
      answer = await ask();
    }
    // The first try may still be running. It shows as a new version once saved.
    for (let i = 0; i < LOST_CHECKS && answer.error === "already_requested"; i += 1) {
      await wait(LOST_CHECK_MS);
      if ((await reload()) && snapshot.saved.current.versionId !== base) {
        answer = await ask();
        break;
      }
    }

    const { ok, current, canUndo = false, canRedo = false, summary = "", error = "" } = answer;
    if (ok && current) {
      update({ saved: { current, canUndo, canRedo } });
      return { ok: true, summary, versionId: current.versionId };
    }
    await reload();
    // Changes made while waiting still fit, unless the edit under them changed.
    if (snapshot.saved.current.versionId !== base) failures += 1;
    if (error === "no_edit" && summary) return { ok: false, message: summary };
    if (lost(answer)) {
      return {
        ok: false,
        message: "The answer was lost. Please check the video before you try again.",
      };
    }
    return { ok: false, message: AI_MESSAGES[error] ?? MESSAGES[error] ?? AI_FALLBACK };
  }

  function ask(prompt: string): Promise<AiReply> {
    const madeAfter = failures;
    update({ pending: snapshot.pending + 1, asking: true, problem: null });
    const reply = queue.then(async (): Promise<AiReply> => {
      const result =
        madeAfter === failures
          ? await sendPrompt(prompt)
          : { ok: false as const, message: `An earlier change was not saved. ${NOT_CHANGED}` };
      update({ pending: snapshot.pending - 1, asking: false });
      return result;
    });
    queue = reply.then(() => undefined);
    return reply;
  }

  function replace(request: () => Promise<EditState | null>): Promise<void> {
    update({ pending: snapshot.pending + 1, problem: null });
    queue = queue.then(async () => {
      const saved = await request().catch(() => null);
      if (saved) update({ saved });
      else await reload();
      update({ pending: snapshot.pending - 1 });
    });
    return queue;
  }

  function enqueue(action: string, extra: object = {}): Promise<void> {
    const madeAfter = failures;
    update({ pending: snapshot.pending + 1, problem: null });
    queue = queue.then(async () => {
      // A failed change drops those behind it, which were made on top of it.
      let error = madeAfter === failures ? await send(action, extra) : null;
      if (error !== null) {
        failures += 1;
        await reload();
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
    /** Asks the AI for an edit. One at a time. */
    ask,
    /**
     * Runs a request that saves a version of its own, in turn with the other
     * changes. It resolves to what is saved then, or to null if nothing was.
     */
    replace,
    undo: () => enqueue("undo"),
    redo: () => enqueue("redo"),
    dismiss: () => update({ problem: null }),
  };
}
export type EditStore = ReturnType<typeof createEditStore>;
