// How the editor asks for a suggested edit, changes it and approves it.
import type { SceneChange } from "@reelchemy/editorial";
import type { EditState } from "../db/versions";
import type { ProposalView } from "./proposals";

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type Proposal = ProposalView;
export type IdeaChange = SceneChange | { change: "another_idea"; instruction: string };
/** `groupId` names the idea that is at fault, if one is. */
export interface Refusal {
  ok: false;
  code: string;
  groupId: string | null;
}
type Answer<T> = ({ ok: true } & T) | Refusal;

const NOTHING_CHANGED = "Your video was not changed.";
const MESSAGES: Record<string, string> = {
  signed_out: "Your session ended. Please sign in again.",
  ai_not_configured: "AI suggestions are not set up here. You can still edit by hand.",
  rate_limited: "You asked for many suggestions in a short time. Please wait a few minutes.",
  no_ideas: "The AI found nothing to improve. You can tell it what you want and ask again.",
  plan_too_long: "This video has too many words for one suggestion. Cut some of it first.",
  plan_deadline: `The suggestion took too long. ${NOTHING_CHANGED} Please try again.`,
  llm_timeout: `The AI took too long. ${NOTHING_CHANGED} Please try again.`,
  llm_limited: `The AI service has reached its limit. ${NOTHING_CHANGED} Please try again later.`,
  llm_filtered: `The AI service refused this video. ${NOTHING_CHANGED}`,
  llm_bad_answer: `The AI gave no usable ideas. ${NOTHING_CHANGED} Please try again.`,
  media_expired: "This video was deleted after 7 days and cannot be edited.",
  stale_version: "The video was changed after this suggestion was made, so it no longer fits.",
  stale_proposal: "These ideas were changed somewhere else. You now see the latest ones.",
  proposal_closed: "This suggestion is closed.",
  proposal_open: "Another suggestion is still open. You now see it.",
  needs_group: "This idea needs another one that you left out.",
  change_not_possible: "This idea cannot be changed like that.",
  unknown_asset: "A picture of this idea is no longer available.",
  already_requested: "The AI is still working on this. Please wait a moment.",
  lost: "The answer was lost. Please try again.",
};
export const describeRefusal = (code: string | null) =>
  MESSAGES[code ?? ""] ?? `That did not work. ${NOTHING_CHANGED} Please try again.`;

export function createProposalClient(apiFetch: ApiFetch, projectId: string) {
  const base = `/api/projects/${projectId}/proposals`;

  async function send<T extends object>(path: string, body?: object): Promise<Answer<T>> {
    const request = () =>
      apiFetch(`${base}${path}`, body && {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    try {
      // A lost answer is asked for again. The same request happens only once.
      const response = await request().catch(request);
      const answer = (await response.json()) as T & { error?: string; groupId?: string | null };
      if (response.ok) return { ok: true, ...answer };
      const code = response.status === 401 ? "signed_out" : (answer.error ?? "failed");
      return { ok: false, code, groupId: answer.groupId ?? null };
    } catch {
      return { ok: false, code: "lost", groupId: null };
    }
  }
  const requestId = () => crypto.randomUUID();

  return {
    read: (id: string) => send<Proposal>(`/${id}`),
    /** Resolves once the model has answered, which can take two minutes. */
    start: (expectedVersionId: string, instruction: string) =>
      send<Proposal>("", { requestId: requestId(), expectedVersionId, ...(instruction ? { instruction } : {}) }),
    change: ({ id, revision }: Proposal, groupId: string, change: IdeaChange) =>
      send<Proposal>(`/${id}/revise`, { requestId: requestId(), expectedRevision: revision, groupId, ...change }),
    approve: ({ id, revision, baseVersionId }: Proposal, groupIds: string[], wantsExport: boolean) =>
      send<EditState & { export: { id: string } | { error: string } | null }>(`/${id}/approve`, {
        requestId: requestId(),
        expectedVersionId: baseVersionId,
        expectedRevision: revision,
        groupIds,
        export: wantsExport,
      }),
    dismiss: (id: string) => send<Proposal>(`/${id}/dismiss`, {}),
  };
}
export type ProposalClient = ReturnType<typeof createProposalClient>;
