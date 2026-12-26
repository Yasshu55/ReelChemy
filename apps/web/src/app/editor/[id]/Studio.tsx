"use client";

import { formatOf } from "@reelchemy/edl";
import type { PlayerRef } from "@remotion/player";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Logo } from "@/components/Site";
import { createEditStore } from "@/lib/edit-store";
import {
  type Media,
  type Project,
  readProject,
  type ReadProblem,
} from "@/lib/project-client";
import { sessionClient } from "@/lib/session-client";
import { AutoEdit } from "./AutoEdit";
import { Chat } from "./Chat";
import { Controls } from "./Controls";
import { Credits } from "./Credits";
import { Export, lastJob } from "./Export";
import { History } from "./History";
import { Images } from "./Images";
import { LeftOut } from "./LeftOut";
import { Music } from "./Music";
import { People } from "./People";
import { Preview, type Trial } from "./Preview";
import { useCutouts } from "./useCutouts";
import { Transcript } from "./Transcript";
import { Transitions } from "./Transitions";
import { useAssets } from "./useAssets";

const PROBLEMS: Record<ReadProblem, string> = {
  signed_out: "Your session ended. Please sign in again.",
  not_found: "This project does not exist.",
  media_expired: "This video was deleted after 7 days. Please upload it again.",
  not_ready: "This video is not ready to edit yet.",
  failed: "The project could not be loaded.",
};
/** Media URLs last two hours. Renew them this long before they end. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** Waits this long before trying again after a problem. */
const RETRY_MS = 15_000;
/** Links signed within one second are identical, so the browser would not retry. */
const NEW_LINK_MS = 1_100;

/**
 * Keeps the signed URLs usable. New ones replace the old while the playhead
 * stays where it is. The edit is never touched.
 */
function useMedia(projectId: string, first: Media) {
  const [media, setMedia] = useState(first);
  const [broken, setBroken] = useState(false);
  const renewing = useRef(false);
  const renewedAt = useRef(0);

  const renew = useCallback(async (delayMs = 0) => {
    if (renewing.current) return;
    renewing.current = true;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    renewedAt.current = Date.now();
    const result = await readProject(sessionClient().apiFetch, projectId);
    renewing.current = false;
    if (result.ok) setMedia(result.media);
    setBroken(!result.ok);
  }, [projectId]);

  useEffect(() => {
    const due = Date.parse(media.expiresAt) - RENEW_BEFORE_MS;
    const check = () => {
      const now = Date.now();
      if (now >= due && now - renewedAt.current >= RETRY_MS) void renew();
    };
    // Checks often instead of setting one long timer, which stops while the
    // computer sleeps.
    const timer = setInterval(check, 5_000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [media, renew]);

  /** New URLs fix an expired one. If they did not help, ask the user. */
  const onMediaError = useCallback(() => {
    if (renewing.current) return;
    if (Date.now() - renewedAt.current < RETRY_MS) setBroken(true);
    else void renew(NEW_LINK_MS);
  }, [renew]);

  return { media, broken, renew, onMediaError };
}

export function Studio({ projectId }: { projectId: string }) {
  const [loaded, setLoaded] = useState<{
    project: Project;
    current: NonNullable<Project["current"]>;
    media: Media;
  } | null>(null);
  const [problem, setProblem] = useState<ReadProblem | null>(null);

  const load = useCallback(async () => {
    setProblem(null);
    const result = await readProject(sessionClient().apiFetch, projectId);
    if (result.ok) setLoaded(result);
    else setProblem(result.problem);
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="studio min-h-dvh bg-page text-ink">
      <header className="border-b border-line">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
          <Logo />
          <Link href="/dashboard" className="shrink-0 border-l border-line pl-4 text-sm text-muted hover:text-ink">
            ← Projects
          </Link>
          <h1 className="truncate text-lg font-semibold">
            {loaded?.project.title ?? "Editor"}
          </h1>
        </div>
      </header>
      <main className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
        {loaded ? (
          <Workspace projectId={projectId} {...loaded} />
        ) : problem ? (
          <div role="alert" className="flex items-center gap-4">
            <p>{PROBLEMS[problem]}</p>
            {problem === "failed" && (
              <button type="button" className="underline" onClick={() => void load()}>
                Try again
              </button>
            )}
            {problem === "signed_out" && (
              <Link href="/login" className="underline">
                Sign in
              </Link>
            )}
          </div>
        ) : (
          <p role="status" className="text-muted">
            Loading project…
          </p>
        )}
      </main>
    </div>
  );
}

function Workspace({
  projectId,
  project,
  current,
  media: firstMedia,
}: {
  projectId: string;
  project: Project;
  current: NonNullable<Project["current"]>;
  media: Media;
}) {
  const [player, setPlayer] = useState<PlayerRef | null>(null);
  const { media, broken, renew, onMediaError } = useMedia(projectId, firstMedia);
  const images = useAssets(projectId, project.assets);
  const [store] = useState(() =>
    createEditStore({
      apiFetch: sessionClient().apiFetch,
      projectId,
      initial: { current, canUndo: project.canUndo, canRedo: project.canRedo },
    }),
  );
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const [job, setJob] = useState(() => lastJob(project));
  const [trial, setTrial] = useState<Trial | null>(null);
  const endTrial = useCallback(() => setTrial(null), []);
  // The one edit that the preview, the transcript and the controls all show.
  const { edl } = snapshot.saved.current;
  const outlines = useCutouts(projectId, edl, media.masterUrl);
  const isWide = formatOf(edl.meta) === "horizontal";
  return (
    <div className={`grid items-start gap-8 ${isWide ? "lg:grid-cols-2" : "lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]"}`}>
      <section aria-label="Preview" className="w-full lg:sticky lg:top-6">
        <Preview
          edl={edl}
          trial={trial}
          onTrialEnd={endTrial}
          masterUrl={media.masterUrl}
          audioUrl={media.audioUrl}
          player={player}
          setPlayer={setPlayer}
          onMediaError={onMediaError}
          images={images}
          outlines={outlines}
        />
        {broken && (
          <p role="alert" className="mt-3 text-sm text-bad">
            The video could not be loaded.{" "}
            <button type="button" className="underline" onClick={() => void renew()}>
              Try again
            </button>
          </p>
        )}
      </section>
      <div className="flex min-w-0 flex-col gap-4">
        <History snapshot={snapshot} store={store} />
        <LeftOut project={project} snapshot={snapshot} store={store} />
        <AutoEdit
          project={project}
          snapshot={snapshot}
          store={store}
          images={images}
          onTrial={setTrial}
          onExport={setJob}
          onApproved={() => player?.seekTo(0)}
        />
        <Export project={project} snapshot={snapshot} job={job} setJob={setJob} />
        <Images projectId={projectId} images={images} />
        <Music projectId={projectId} edl={edl} store={store} images={images} />
        <Chat snapshot={snapshot} store={store} />
        <People edl={edl} store={store} player={player} />
        <Credits edl={edl} store={store} images={images} />
        <Controls edl={edl} store={store} />
        <Transitions edl={edl} store={store} />
        <Transcript edl={edl} store={store} player={player} />
      </div>
    </div>
  );
}
