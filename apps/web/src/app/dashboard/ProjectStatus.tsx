"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  describeFailure,
  type Progress,
  readProgress,
  startProcessing,
} from "@/lib/ingest-client";
import { sessionClient } from "@/lib/session-client";

const POLL_MS = 3_000;

export function ProjectStatus({
  projectId,
  title,
  status,
  errorCode,
  hasRun,
}: Progress & { projectId: string; title: string; hasRun: boolean }) {
  const router = useRouter();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  // Reading the project is also what ends an attempt that ran out of time.
  useEffect(() => {
    if (status !== "ingesting") return;
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      const progress = await readProgress(sessionClient().apiFetch, projectId);
      if (stopped) return;
      if (progress && progress.status !== "ingesting") router.refresh();
      else timer = setTimeout(poll, POLL_MS);
    };
    timer = setTimeout(poll, POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [projectId, status, router]);

  async function start() {
    setStarting(true);
    setStartError(null);
    const error = await startProcessing(sessionClient().apiFetch, projectId);
    setStartError(error);
    setStarting(false);
    router.refresh();
  }

  if (status === "ready") {
    return (
      <span className="flex items-center gap-3 text-sm">
        <span className="text-good">Ready</span>
        {hasRun && (
          <Link
            href={`/dashboard?project=${projectId}`}
            aria-label={`Show: ${title}`}
            className="shrink-0 rounded-lg border border-edge px-3 py-1.5 hover:bg-raised"
          >
            Show
          </Link>
        )}
        <Link
          href={`/editor/${projectId}`}
          aria-label={`Edit: ${title}`}
          className="shrink-0 rounded-lg border border-edge px-3 py-1.5 hover:bg-raised"
        >
          Edit
        </Link>
      </span>
    );
  }
  if (status === "ingesting") {
    return (
      <span role="status" className="text-sm text-muted">
        Processing…
      </span>
    );
  }
  const code = startError ?? errorCode;
  const failure = code === null ? null : describeFailure(code);
  return (
    <span className="flex items-center gap-3 text-right text-sm">
      {failure ? (
        <span role="alert" className="text-bad">
          {failure.message}
        </span>
      ) : (
        <span className="text-muted">Not processed yet</span>
      )}
      {(failure?.canRetry ?? true) && (
        <button
          type="button"
          disabled={starting}
          aria-label={`${failure ? "Try again" : "Process"}: ${title}`}
          onClick={() => void start()}
          className="shrink-0 rounded-lg border border-edge px-3 py-1.5 hover:bg-raised disabled:opacity-50"
        >
          {starting ? "Starting…" : failure ? "Try again" : "Process"}
        </button>
      )}
    </span>
  );
}
