"use client";

import { firstChoice, type Plan, type PlanContext } from "@reelchemy/editorial";
import type { EdlV1 } from "@reelchemy/edl";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EditorSnapshot, EditStore } from "@/lib/edit-store";
import { MAX_PROMPT_LENGTH } from "@/lib/limits";
import { type Project, readProject } from "@/lib/project-client";
import { createProposalClient, describeRefusal, type IdeaChange, type Proposal } from "@/lib/proposal-client";
import { describeExportFailure } from "@/lib/render-client";
import { changedPassage, toggleIdea, tryIdeas } from "@/lib/review";
import { sessionClient } from "@/lib/session-client";
import { type Job, newJob } from "./Export";
import { Idea, titlesOf } from "./Idea";
import type { Trial } from "./Preview";
import { button, heading, primary } from "./styles";
import type { Assets } from "./useAssets";

const POLL_MS = 2_000;

interface AutoEditProps {
  project: Project;
  snapshot: EditorSnapshot;
  store: EditStore;
  images: Assets;
  /** Plays a passage of a video that is not saved. */
  onTrial: (trial: Trial | null) => void;
  onExport: (job: Job) => void;
  /** The approved edit is in place. */
  onApproved: () => void;
}

export function AutoEdit({ project, snapshot, store, images, onTrial, onExport, onApproved }: AutoEditProps) {
  const { apiFetch } = sessionClient();
  const client = useMemo(() => createProposalClient(apiFetch, project.id), [apiFetch, project.id]);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [isAsking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const show = useCallback((next: Proposal) => {
    if (next.status === "failed") setProblem(describeRefusal(next.errorCode));
    setProposal(next.status === "ready" || next.status === "planning" ? next : null);
  }, []);
  const read = useCallback(
    async (id: string) => {
      const answer = await client.read(id);
      if (answer.ok) show(answer);
      return answer.ok;
    },
    [client, show],
  );
  /** Shows the one that is open, for example after a reload or in a second tab. */
  const findOpen = useCallback(async () => {
    const found = await readProject(apiFetch, project.id);
    return found.ok ? (found.project.proposal?.id ?? null) : null;
  }, [apiFetch, project.id]);

  const firstId = project.proposal?.id;
  useEffect(() => {
    if (firstId) void read(firstId);
  }, [firstId, read]);
  const planningId = proposal?.status === "planning" ? proposal.id : null;
  useEffect(() => {
    if (!planningId) return;
    const timer = setInterval(() => void read(planningId), POLL_MS);
    return () => clearInterval(timer);
  }, [planningId, read]);

  const start = async (wish: string) => {
    setProblem(null);
    setNote(null);
    setAsking(true);
    const answer = await client.start(snapshot.saved.current.versionId, wish);
    setAsking(false);
    if (answer.ok) return show(answer);
    setProblem(describeRefusal(answer.code));
    const openId = answer.code === "proposal_open" ? await findOpen() : null;
    if (openId) await read(openId);
  };
  /** Also ends a plan in the making. Its answer is then ignored. */
  const dismiss = async () => {
    onTrial(null);
    const id = proposal?.id ?? (await findOpen());
    if (!id) return;
    const answer = await client.dismiss(id);
    if (answer.ok) show(answer);
    else setProblem(describeRefusal(answer.code));
  };

  const isPlanning = isAsking || planningId !== null;
  const isStale = proposal !== null && proposal.baseVersionId !== snapshot.saved.current.versionId;
  return (
    <section aria-label="Auto Edit" className="flex flex-col gap-3">
      <h2 className={heading}>Auto Edit</h2>
      {isPlanning ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm text-neutral-300">
            The AI is planning your edit. This can take two minutes, and you can close the page meanwhile.
          </p>
          <button type="button" className={button} onClick={() => void dismiss()}>
            Cancel
          </button>
        </div>
      ) : proposal?.plan && !isStale ? (
        <Review
          // Another suggestion starts with a fresh choice.
          key={proposal.id}
          proposal={proposal}
          plan={proposal.plan}
          {...{ client, snapshot, store, images, onTrial, onExport, show }}
          reload={() => read(proposal.id)}
          onDismiss={() => void dismiss()}
          onApproved={(text) => {
            setProposal(null);
            setNote(text);
            onApproved();
          }}
        />
      ) : (
        <>
          {isStale && (
            <p role="status" className="text-sm text-yellow-200">
              You changed the video after the last suggestion, so it no longer fits. Undo your change to get it back, or ask for a new one.
            </p>
          )}
          <Start isBusy={snapshot.pending > 0} onStart={start} />
        </>
      )}
      {note && (
        <p role="status" className="text-sm text-green-300">
          {note}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-sm text-red-300">
          {problem}
        </p>
      )}
    </section>
  );
}

function Start({ isBusy, onStart }: { isBusy: boolean; onStart: (wish: string) => Promise<void> }) {
  const [wish, setWish] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void onStart(wish.trim());
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <p className="text-sm text-neutral-300">
        The AI reads your words and suggests cuts, captions and scenes. It can use the pictures you added below. Your video changes only after you approve.
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          aria-label="Wishes for the edit"
          placeholder="Any wishes? For example: keep it calm"
          maxLength={MAX_PROMPT_LENGTH}
          value={wish}
          onChange={(event) => setWish(event.target.value)}
          className="min-w-48 flex-1 rounded-lg border border-neutral-700 bg-transparent px-3 py-1.5 text-sm"
        />
        <button type="submit" className={primary} disabled={isBusy}>
          Suggest an edit
        </button>
      </div>
    </form>
  );
}

interface ReviewProps extends Pick<AutoEditProps, "snapshot" | "store" | "images" | "onTrial" | "onExport"> {
  client: ReturnType<typeof createProposalClient>;
  proposal: Proposal;
  plan: Plan;
  show: (next: Proposal) => void;
  reload: () => Promise<boolean>;
  onDismiss: () => void;
  onApproved: (note: string) => void;
}

function Review(props: ReviewProps) {
  const { client, proposal, plan, snapshot, store, images, onTrial, onExport, show, reload, onDismiss, onApproved } = props;
  const [chosen, setChosen] = useState(() => firstChoice(plan.groups));
  /** The idea that is being changed, or "approve". */
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ groupId: string | null; text: string } | null>(null);
  const saved = snapshot.saved.current.edl;

  const context = useMemo<PlanContext>(
    () => ({
      edl: saved,
      analysis: { sourceDurationMs: saved.meta.sourceDurationMs, silences: proposal.silences },
      images: images.assets.flatMap(({ id, description, status, isRemoved, width, height }) =>
        status === "ready" && !isRemoved && width && height ? [{ id, description, width, height }] : [],
      ),
      proposalId: proposal.id,
    }),
    [saved, proposal, images.assets],
  );
  const { faultyId } = useMemo(() => tryIdeas(context, plan, chosen), [context, plan, chosen]);
  // The words of a scene are shown as they will be, without the chosen cuts.
  const edited = useMemo<EdlV1>(() => {
    const words = plan.groups.flatMap(({ id, kind }) => (kind !== "scene" && chosen.has(id) ? [id] : []));
    return tryIdeas(context, plan, new Set(words)).edl ?? saved;
  }, [context, plan, chosen, saved]);
  const passages = useMemo(
    () =>
      new Map(
        plan.groups.flatMap(({ id, kind }) => {
          if (kind !== "cut") return [];
          const { edl } = tryIdeas(context, plan, toggleIdea(plan, new Set(), id));
          const passage = edl && changedPassage(saved, edl);
          return passage ? [[id, { edl, ...passage }] as const] : [];
        }),
      ),
    [context, plan, saved],
  );
  // Stops a passage that belongs to this review.
  const stop = useRef(onTrial);
  stop.current = onTrial;
  useEffect(() => () => stop.current(null), []);

  const titles = titlesOf(plan);
  const change = async (groupId: string, what: IdeaChange) => {
    setProblem(null);
    setBusy(groupId);
    const answer = await client.change(proposal, groupId, what);
    setBusy(null);
    if (answer.ok) {
      show(answer);
      setChosen((before) => (before.has(groupId) || !answer.plan ? before : toggleIdea(answer.plan, before, groupId)));
      return;
    }
    setProblem({ groupId, text: describeRefusal(answer.code) });
    await reload();
  };
  const approve = async (wantsExport: boolean) => {
    onTrial(null);
    setProblem(null);
    setBusy("approve");
    const groupIds = plan.groups.flatMap(({ id }) => (chosen.has(id) ? [id] : []));
    const outcome: { note?: string } = {};
    await store.replace(async () => {
      const answer = await client.approve(proposal, groupIds, wantsExport);
      if (!answer.ok) {
        setProblem({ groupId: answer.groupId, text: describeRefusal(answer.code) });
        await reload();
        return null;
      }
      const { export: started, current, canUndo, canRedo } = answer;
      outcome.note = "Your edit is ready. Undo brings back the video from before.";
      if (started && "id" in started) onExport(newJob(started.id, current));
      if (started && "error" in started) {
        outcome.note = `Your edit is saved, but its export did not start. ${describeExportFailure(started.error)}`;
      }
      return { current, canUndo, canRedo };
    });
    setBusy(null);
    if (outcome.note) onApproved(outcome.note);
  };

  const isBusy = busy !== null;
  const cannotApprove = isBusy || chosen.size === 0 || faultyId !== null || snapshot.pending > 0;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">{plan.summary}</p>
      <ol className="flex flex-col gap-3">
        {plan.groups.map((group) => {
          const passage = passages.get(group.id);
          const title = titles.get(group.id) ?? "";
          return (
            <Idea
              key={group.id}
              {...{ group, title, saved, edited, images, isBusy }}
              isChosen={chosen.has(group.id)}
              onToggle={() => {
                setProblem(null);
                setChosen(toggleIdea(plan, chosen, group.id));
              }}
              onListen={
                passage
                  ? (which) =>
                      onTrial({
                        edl: which === "before" ? saved : passage.edl,
                        ...passage[which],
                        label: which === "before" ? `${title}: how it is now` : `${title}: with the cut`,
                      })
                  : null
              }
              onChange={(what) => void change(group.id, what)}
              isChanging={busy === group.id}
              problem={
                problem?.groupId === group.id
                  ? problem.text
                  : faultyId === group.id
                    ? "This does not work with the ideas you chose. Leave it out, or choose the others again."
                    : null
              }
            />
          );
        })}
      </ol>
      {plan.dropped > 0 && (
        <p className="text-sm text-neutral-300">
          {plan.dropped === 1 ? "One more idea did not work and was left out." : `${plan.dropped} more ideas did not work and were left out.`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primary} disabled={cannotApprove} onClick={() => void approve(true)}>
          Approve & export
        </button>
        <button type="button" className={button} disabled={cannotApprove} onClick={() => void approve(false)}>
          Approve selected
        </button>
        <button type="button" className={button} disabled={isBusy} onClick={onDismiss}>
          Dismiss
        </button>
        <span role="status" className="text-sm text-neutral-300">
          {busy === "approve" ? "Making your edit…" : `${chosen.size} of ${plan.groups.length} chosen`}
        </span>
      </div>
      {problem && !titles.has(problem.groupId ?? "") && (
        <p role="alert" className="text-sm text-red-300">
          {problem.text}
        </p>
      )}
    </div>
  );
}
