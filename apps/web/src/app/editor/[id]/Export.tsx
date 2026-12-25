"use client";

import { type Dispatch, type SetStateAction, useEffect, useRef, useState } from "react";
import type { EditorSnapshot } from "@/lib/edit-store";
import type { Project } from "@/lib/project-client";
import {
  describeExportFailure,
  type ExportState,
  readExport,
  startExport,
} from "@/lib/render-client";
import { sessionClient } from "@/lib/session-client";
import { button, heading, panel } from "./styles";

const POLL_MS = 3_000;

export interface Job extends Pick<ExportState, "status" | "progressPct" | "errorCode"> {
  id: string;
  versionId: string;
  versionNumber: number;
}
const isRunning = (job: Job | null) => job?.status === "queued" || job?.status === "rendering";

/** The last export of the project, so that a reload does not lose it. */
export function lastJob({ latestRender, versions }: Project): Job | null {
  if (!latestRender) return null;
  const { id, edlVersionId, status, progressPct, errorCode } = latestRender;
  const versionNumber = versions.find((v) => v.id === edlVersionId)?.versionNumber ?? 0;
  return { id, versionId: edlVersionId, versionNumber, status, progressPct, errorCode };
}

export const newJob = (id: string, version: { versionId: string; versionNumber: number }): Job => ({
  id,
  versionId: version.versionId,
  versionNumber: version.versionNumber,
  status: "queued",
  progressPct: 0,
  errorCode: null,
});

export function Export({ project, snapshot, job, setJob }: {
  project: Project;
  snapshot: EditorSnapshot;
  /** The export that is shown. An approved suggestion can start one too. */
  job: Job | null;
  setJob: Dispatch<SetStateAction<Job | null>>;
}) {
  const { apiFetch } = sessionClient();
  const { versionId, versionNumber } = snapshot.saved.current;
  const [starting, setStarting] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  const running = isRunning(job);
  const jobId = job?.id;
  useEffect(() => {
    if (!jobId || !running) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let left = false;
    const poll = async () => {
      const state = await readExport(apiFetch, project.id, jobId);
      if (left) return;
      if (state) {
        const { status, progressPct, errorCode } = state;
        setJob((old) => old && { ...old, status, progressPct, errorCode });
      }
      timer = setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    // Also runs once the export has ended, which stops the polling.
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [apiFetch, project.id, jobId, running, setJob]);

  const start = async () => {
    setProblem(null);
    setStarting(true);
    const result = await startExport(apiFetch, project.id, versionId);
    setStarting(false);
    if ("errorCode" in result) return setProblem(describeExportFailure(result.errorCode));
    setJob(newJob(result.id, snapshot.saved.current));
  };

  /** Links last ten minutes, so every click gets a new one. */
  const download = async () => {
    if (!job) return;
    setProblem(null);
    setPreparing(true);
    const state = await readExport(apiFetch, project.id, job.id);
    setPreparing(false);
    // In a frame, a failed download cannot replace the editor.
    if (state?.downloadUrl && frame.current) frame.current.src = state.downloadUrl;
    else if (state?.errorCode) setJob({ ...job, ...state });
    else setProblem("The download could not start. Please try again.");
  };

  const done = job?.status === "completed";
  const current = job?.versionId === versionId;
  const failure = problem ?? (job?.status === "failed" ? describeExportFailure(job.errorCode) : null);
  return (
    <section aria-label="Export" className={`${panel} flex flex-col gap-3`}>
      <h2 className={heading}>Export</h2>
      <div className="flex flex-wrap items-center gap-3">
        {done && (
          <button type="button" className={button} disabled={preparing} onClick={() => void download()}>
            Download MP4
          </button>
        )}
        {!(done && current) && (
          <button
            type="button"
            className={button}
            disabled={running || starting || snapshot.pending > 0}
            onClick={() => void start()}
          >
            Export version {versionNumber}
          </button>
        )}
        <span role="status" className="text-sm text-muted">
          {starting
            ? "Starting…"
            : running
              ? `Exporting version ${job?.versionNumber}. You can keep editing.`
              : done
                ? `Version ${job.versionNumber} is ready.${current ? "" : " It does not have your newer changes."}`
                : ""}
        </span>
      </div>
      {running && (
        <progress
          aria-label="Export progress"
          className="h-2 w-full max-w-md"
          max={100}
          value={job?.progressPct}
        />
      )}
      {failure && (
        <p role="alert" className="text-sm text-bad">
          {failure}
        </p>
      )}
      <iframe ref={frame} title="Download" hidden />
    </section>
  );
}
