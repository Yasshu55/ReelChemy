"use client";

import { formatOf } from "@reelchemy/edl";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { startProcessing } from "@/lib/ingest-client";
import type { Project } from "@/lib/project-client";
import { type ExportState, readExport } from "@/lib/render-client";
import { creditsOf, describeRun, type Step } from "@/lib/run-progress";
import { sessionClient } from "@/lib/session-client";
import { retryRun } from "@/lib/start-client";

const POLL_MS = 2_500;
/** A link that was just made did not help either, so the file is the problem. */
const NEW_LINK_MS = 15_000;
const quiet = "rounded-lg border border-edge px-4 py-2 text-sm hover:bg-raised disabled:opacity-50";

interface Seen {
  project: Project;
  render: ExportState | null;
}

/** One project on its way to the finished video, and then the video itself. */
export function RunCard({ projectId }: { projectId: string }) {
  const [seen, setSeen] = useState<Seen | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const readAt = useRef(0);
  const frame = useRef<HTMLIFrameElement>(null);

  const read = useCallback(async (): Promise<Seen | null> => {
    const { apiFetch } = sessionClient();
    try {
      const response = await apiFetch(`/api/projects/${projectId}`);
      if (response.status === 410) setProblem("This video was deleted after 7 days.");
      else if (response.status === 401) setProblem("Your session ended. Please sign in again.");
      else if (response.status === 404) setProblem("This project does not exist.");
      if (!response.ok) return null;
      const project = (await response.json()) as Project;
      const jobId = project.run?.renderJobId;
      const render = jobId ? await readExport(apiFetch, projectId, jobId) : null;
      const next = { project, render };
      readAt.current = Date.now();
      setProblem(null);
      setSeen(next);
      return next;
    } catch {
      return null;
    }
  }, [projectId]);

  const progress = seen && describeRun(seen.project, seen.render);
  const isRunning = progress?.isRunning ?? true;
  const isStopped = problem !== null;
  useEffect(() => {
    if (!isRunning || isStopped) return;
    let timer: ReturnType<typeof setTimeout>;
    let left = false;
    const poll = async () => {
      await read();
      if (!left) timer = setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [isRunning, isStopped, read]);

  const again = async (what: "ingest" | "run") => {
    setBusy(true);
    const { apiFetch } = sessionClient();
    const error = await (what === "ingest" ? startProcessing : retryRun)(apiFetch, projectId);
    if (error) setProblem(error === "rate_limited" ? "Too many attempts. Please wait ten minutes." : "That did not work. Please reload the page and try again.");
    else await read();
    setBusy(false);
  };

  /** Links last ten minutes, so every click gets a new one. */
  const download = async () => {
    setBusy(true);
    const jobId = seen?.project.run?.renderJobId;
    const render = jobId ? await readExport(sessionClient().apiFetch, projectId, jobId) : null;
    // In a frame, a failed download cannot replace the page.
    if (render?.downloadUrl && frame.current) frame.current.src = render.downloadUrl;
    else setProblem("The download could not start. Please reload the page and try again.");
    setBusy(false);
  };

  if (!seen || !progress) {
    return (
      <section aria-label="Your video" className="rounded-2xl border border-line bg-surface p-5">
        <p role={problem ? "alert" : "status"} className="text-muted">{problem ?? "Loading…"}</p>
      </section>
    );
  }
  const { project } = seen;
  const { steps, percent, failure, note, checked, warnings, videoUrl } = progress;
  const credits = videoUrl ? creditsOf(project) : [];
  const meta = project.current?.edl.meta;
  const isWide = meta ? formatOf(meta) === "horizontal" : project.run?.format === "horizontal";
  const copy = async () => {
    await navigator.clipboard.writeText(credits.map(({ credit }) => credit).join("\n")).catch(() => undefined);
    setCopied(true);
  };
  return (
    <section aria-label="Your video" className="flex flex-col gap-5 rounded-2xl border border-line bg-surface p-5 shadow-sm sm:flex-row">
      <div className={`${isWide ? "aspect-16/9 max-w-md" : "aspect-9/16 max-w-64"} w-full shrink-0 self-center overflow-hidden rounded-xl bg-raised sm:self-start`}>
        {videoUrl ? (
          <video
            controls
            playsInline
            preload="metadata"
            aria-label="Finished video"
            src={videoUrl}
            className="h-full w-full"
            // The link lasts ten minutes. Then a new one is asked for.
            onError={() => {
              if (Date.now() - readAt.current > NEW_LINK_MS) void read();
            }}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-muted">
            {percent === null ? (failure ? "No video yet" : "Working…") : `${percent}%`}
          </div>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <h2 className="truncate text-lg font-semibold">{project.title}</h2>
        {videoUrl ? (
          <p role="status" className="text-good">Your video is ready.</p>
        ) : (
          <ol aria-label="Progress" className="flex flex-col gap-2">
            {steps.map((step) => (
              <StepLine key={step.label} {...step} />
            ))}
          </ol>
        )}
        {percent !== null && <progress aria-label="MP4 progress" max={100} value={percent} className="w-full max-w-sm accent-accent" />}
        {progress.isRunning && <p className="text-sm text-muted">{(project.durationMs ?? 0) > 90_000 ? "A long video can take an hour or more." : "This takes about ten minutes."} You can close this page. The video will be here.</p>}
        {note && <p className="text-sm text-warn">{note}</p>}
        {checked && <p className="text-sm text-muted">{checked}</p>}
        {warnings.length > 0 && (
          <ul aria-label="Worth a look" className="flex flex-col gap-1 text-sm text-warn">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
        {(failure ?? problem) && (
          <p role="alert" className="text-sm text-bad">{failure?.message ?? problem}</p>
        )}
        <div className="flex flex-wrap gap-3">
          {videoUrl && (
            <button type="button" disabled={busy} onClick={() => void download()} className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-on-accent hover:bg-accent-strong disabled:opacity-50">
              Download MP4
            </button>
          )}
          {(videoUrl || (failure && project.current)) && (
            <Link href={`/editor/${projectId}`} className={quiet}>
              Edit this video
            </Link>
          )}
          {failure?.retry && (
            <button type="button" className={quiet} disabled={busy} onClick={() => void again(failure.retry!)}>
              Try again
            </button>
          )}
          {videoUrl && note && (
            <button type="button" className={quiet} disabled={busy} onClick={() => void again("run")}>
              Try the full edit again
            </button>
          )}
        </div>
        {videoUrl && (project.run?.leftOut.length ?? 0) > 0 && (
          <p className="text-sm text-muted">
            The AI was not sure about {project.run!.leftOut.length === 1 ? "one cut" : `${project.run!.leftOut.length} cuts`} and left {project.run!.leftOut.length === 1 ? "it" : "them"} out. You can decide in the editor.
          </p>
        )}
        {credits.length > 0 && (
          <div className="flex flex-col gap-1 text-sm text-muted">
            <h3 className="font-medium">Credits for your post</h3>
            <ul>
              {credits.map(({ credit, url }) => (
                <li key={credit} className="break-words">
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer" className="underline">{credit}</a>
                  ) : (
                    credit
                  )}
                </li>
              ))}
            </ul>
            <button type="button" className="self-start underline" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy credits"}
            </button>
          </div>
        )}
        <iframe ref={frame} title="Download" hidden />
      </div>
    </section>
  );
}

function StepLine({ label, state }: Step) {
  return (
    <li aria-current={state === "now" ? "step" : undefined} className={`flex items-center gap-3 ${state === "later" ? "text-muted" : ""}`}>
      <span aria-hidden className={`flex size-5 items-center justify-center rounded-full border text-xs ${state === "done" ? "border-good text-good" : state === "now" ? "animate-pulse border-accent bg-accent" : "border-edge"}`}>
        {state === "done" ? "✓" : ""}
      </span>
      {label}
      {state === "done" && <span className="sr-only"> (done)</span>}
    </li>
  );
}
