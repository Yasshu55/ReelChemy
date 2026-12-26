// Sends a video with its pictures and the wishes of the user, and starts the
// automatic edit. In the browser.
import { addImage, checkImage, describeImageFailure } from "./asset-client";
import { startProcessing } from "./ingest-client";
import type { RunView } from "./run";
import { checkFile, createUpload, type PutOptions, type UploadError } from "./upload-client";
import type { ReferenceTicket } from "./user-styles";

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type StartChoice = Pick<RunView, "mode" | "pace" | "format" | "style" | "footage"> & {
  /** Left out by the dashboard, so the settings of the server decide. */
  model?: string;
  /** Who writes down the speech. Left out, the settings of the server decide. */
  speech?: string;
  wish: string;
  /** Names a comparison. */
  tag?: string;
};
export interface StartPicture {
  id: string;
  file: File;
  /** What it shows or proves, in the words of the user. May be empty. */
  note: string;
}
export type StartResult =
  | { ok: true; projectId: string; /** Null, or why processing did not start. */ processing: string | null; /** What was left out, and why. */ lostFiles: string[] }
  | { ok: false; error: UploadError };

interface Dependencies {
  apiFetch: ApiFetch;
  put: (options: PutOptions) => Promise<number>;
  readDuration: (file: File) => Promise<number | null>;
}

const post = (body?: object): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body ?? {}),
});

/** One start that can be tried again. Nothing that arrived is sent twice. */
export function createStart(
  { video, pictures, reference = null, choice }: { video: File; pictures: readonly StartPicture[]; /** A video whose look is wanted. The user has confirmed the right to use it. */ reference?: File | null; choice: StartChoice },
  { apiFetch, put, readDuration }: Dependencies,
) {
  const upload = createUpload(video, { apiFetch, put, readDuration }, choice.speech);
  /** By project, because a second try can get a new one. */
  const sent = new Set<string>();
  let made: { projectId: string; ticket: ReferenceTicket; isStarted: boolean } | null = null;

  return async function run(signal: AbortSignal, onProgress: (fraction: number) => void): Promise<StartResult> {
    const lost: string[] = [];
    const sendPictures = async (projectId: string) => {
      for (const { id, file, note } of pictures) {
        const key = `${projectId} ${id}`;
        if (sent.has(key) || signal.aborted) continue;
        const description = (note.trim() || file.name.replace(/\.[^.]*$/, "").trim() || "Picture").slice(0, 200);
        const problem = await addImage({ apiFetch, put }, projectId, { file, description, signal, onProgress: () => undefined });
        if (problem) lost.push(`${file.name}: ${describeImageFailure(problem)}`);
        else sent.add(key);
      }
    };
    /** Makes room for the reference video. Without it the edit goes on in the chosen style. */
    const addReference = async (projectId: string): Promise<boolean> => {
      if (!reference || (made?.projectId === projectId && made.isStarted)) return reference !== null;
      const lose = (why: string) => void lost.push(`${reference.name}: ${why}`);
      const problem = await checkFile(reference, readDuration);
      if (problem) {
        lose(describeReferenceFailure(problem));
        return false;
      }
      const body = { filename: reference.name, contentLength: reference.size, rightsConfirmed: true, ...(made?.projectId === projectId ? { referenceId: made.ticket.referenceId } : {}) };
      const response = await apiFetch(`/api/projects/${projectId}/reference`, { ...post(body), signal });
      const answer = (await response.json()) as ReferenceTicket & { error?: string };
      if (response.ok) made = { projectId, ticket: answer, isStarted: false };
      else lose(describeReferenceFailure(answer.error ?? "failed"));
      return response.ok;
    };
    const sendReference = async () => {
      if (!reference || !made || made.isStarted) return;
      const { ticket } = made;
      const isThere = await put({ url: ticket.uploadUrl, file: reference, contentType: ticket.contentType, signal, onProgress: () => undefined }).catch(() => 0);
      const started = isThere === 200 && (await apiFetch(`/api/user-styles/${ticket.referenceId}/start`, { ...post(), signal }).catch(() => null))?.ok;
      if (started) made.isStarted = true;
      else if (!signal.aborted) lost.push(`${reference.name}: ${describeReferenceFailure("failed")}`);
    };
    let sending: Promise<unknown> = Promise.resolve();
    const result = await upload(signal, onProgress, async (projectId) => {
      // The speech belongs to the project, not to the run.
      const { wish, tag = "", speech: _, ...rest } = choice;
      const isStyled = await addReference(projectId);
      const response = await apiFetch(`/api/projects/${projectId}/run`, { ...post({ ...rest, ...(wish.trim() ? { wish } : {}), ...(tag.trim() ? { tag } : {}), ...(isStyled && made ? { referenceId: made.ticket.referenceId } : {}) }), signal });
      if (!response.ok) return response.status === 401 ? "signed_out" : response.status === 429 ? "rate_limited" : "failed";
      sending = Promise.all([choice.mode === "full" ? sendPictures(projectId) : null, isStyled ? sendReference() : null]);
      return null;
    });
    await sending;
    if (!result.ok) return result;
    if (signal.aborted) return { ok: false, error: "cancelled" };
    return { ...result, processing: await startProcessing(apiFetch, result.projectId), lostFiles: lost };
  };
}

const REFERENCE_MESSAGES: Record<string, string> = {
  empty: "That file is empty.",
  too_large: "A reference video can have 500 MB.",
  too_long: "A reference video can be 5 minutes long.",
  unsupported_type: "Please choose an MP4, MOV or WebM file.",
  too_many_styles: "You have 20 styles of your own. Delete one first.",
  rate_limited: "Too many uploads. Please wait ten minutes.",
};
export const describeReferenceFailure = (code: string) => REFERENCE_MESSAGES[code] ?? "It could not be sent, so the video has the style that you chose.";

export const checkPicture = (file: File): string | null => {
  const problem = checkImage(file);
  return problem && `${file.name}: ${describeImageFailure(problem)}`;
};

/** Goes on after a failure. Null, or an error code. */
export async function retryRun(apiFetch: ApiFetch, projectId: string): Promise<string | null> {
  try {
    const response = await apiFetch(`/api/projects/${projectId}/run/retry`, post());
    if (response.ok) return null;
    return response.status === 401 ? "signed_out" : response.status === 429 ? "rate_limited" : "failed";
  } catch {
    return "failed";
  }
}

const NOTES: Record<string, string> = {
  ai_not_configured: "No AI model is set up here, so this video has captions and shorter pauses only.",
  no_ideas: "The AI had no edit that works for this video, so it has captions and shorter pauses only.",
  plan_too_long: "This video has too many words for the AI, so it has captions and shorter pauses only.",
  rate_limited: "You made many AI edits in a short time, so this video has captions and shorter pauses only. Try again in ten minutes.",
  llm_timeout: "The AI took too long, so this video has captions and shorter pauses only.",
  llm_limited: "The AI service has reached its limit, so this video has captions and shorter pauses only.",
  llm_unavailable: "The AI could not be reached, so this video has captions and shorter pauses only.",
  reference_failed: "The style of your reference video could not be used, so this video has the style that you chose beside it.",
  stale_version: "You changed the video while the AI was working, so your version was kept.",
};
export const describeNote = (note: string) =>
  NOTES[note] ?? "The AI edit did not work this time, so this video has captions and shorter pauses only.";
