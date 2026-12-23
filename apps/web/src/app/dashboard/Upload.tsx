"use client";

import { useRouter } from "next/navigation";
import { type DragEvent, useEffect, useRef, useState } from "react";
import { startProcessing } from "@/lib/ingest-client";
import { sessionClient } from "@/lib/session-client";
import {
  createUpload,
  putWithProgress,
  readVideoDuration,
  type UploadError,
} from "@/lib/upload-client";
import { ACCEPTED_FILES } from "@/lib/upload-rules";

const MESSAGES: Record<UploadError, string> = {
  cancelled: "Upload cancelled.",
  empty: "That file is empty.",
  failed: "The upload did not finish. Check your connection and try again.",
  rate_limited: "Too many uploads. Please wait ten minutes and try again.",
  signed_out: "Your session ended. Please sign in again.",
  too_large: "That file is over 100 MB.",
  too_long: "That video is over 60 seconds.",
  unsupported_type: "Please choose an MP4, MOV or WebM file.",
};
const RETRYABLE: UploadError[] = ["cancelled", "failed", "rate_limited"];

type State =
  | { step: "idle" }
  | { step: "uploading"; name: string; fraction: number }
  | { step: "failed"; error: UploadError }
  | { step: "done"; name: string; processing: boolean };

export function Upload() {
  const router = useRouter();
  const [state, setState] = useState<State>({ step: "idle" });
  const [dragging, setDragging] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const retry = useRef<(() => Promise<void>) | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const busy = state.step === "uploading";

  useEffect(() => {
    // A file chosen before this code had loaded is still waiting in the input.
    take(input.current);
    mounted.current = true;
    return () => {
      mounted.current = false;
      // In development React removes and restores this component once, right
      // after it loads. Only a real removal may cancel an upload.
      setTimeout(() => {
        if (!mounted.current) controller.current?.abort();
      });
    };
  }, []);

  // Leaving the page stops the upload, so let the browser ask first.
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  function start(file: File | undefined) {
    if (!file || busy) return;
    const upload = createUpload(file, {
      apiFetch: sessionClient().apiFetch,
      put: putWithProgress,
      readDuration: readVideoDuration,
    });
    const { name } = file;
    retry.current = async () => {
      const abort = new AbortController();
      controller.current = abort;
      setState({ step: "uploading", name, fraction: 0 });
      const result = await upload(abort.signal, (fraction) =>
        setState({ step: "uploading", name, fraction }),
      );
      if (result.ok) {
        const { apiFetch } = sessionClient();
        const error = await startProcessing(apiFetch, result.projectId);
        setState({ step: "done", name, processing: error === null });
      } else {
        setState({ step: "failed", error: result.error });
      }
      router.refresh();
    };
    void retry.current();
  }

  function take(element: HTMLInputElement | null) {
    const file = element?.files?.[0];
    // Lets the same file be chosen again.
    if (element) element.value = "";
    start(file);
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    start(event.dataTransfer.files[0]);
  }

  const percent = busy ? Math.round(state.fraction * 100) : 0;
  return (
    <section
      aria-label="Upload a video"
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={drop}
      className={`flex flex-col items-center gap-4 rounded-xl border border-dashed px-6 py-10 text-center ${
        dragging ? "border-white bg-neutral-900" : "border-neutral-700"
      }`}
    >
      {state.step === "uploading" ? (
        <>
          <p className="max-w-full truncate">Uploading {state.name}</p>
          <progress
            aria-label="Upload progress"
            max={100}
            value={percent}
            className="w-full max-w-md accent-white"
          />
          <p className="text-sm text-neutral-300 tabular-nums">{percent}%</p>
          <button
            type="button"
            onClick={() => controller.current?.abort()}
            className="rounded-lg border border-neutral-700 px-4 py-2 text-sm hover:bg-neutral-900"
          >
            Cancel
          </button>
        </>
      ) : (
        <>
          {state.step === "failed" && (
            <p role="alert" className="text-red-300">
              {MESSAGES[state.error]}
            </p>
          )}
          {state.step === "done" && (
            <p role="status" className="max-w-full text-green-300">
              Uploaded {state.name}.{" "}
              {state.processing
                ? "Processing has started."
                : "Processing did not start. Try again from the list below."}
            </p>
          )}
          <p className="text-neutral-300">
            Drop a video here, or choose one. MP4, MOV or WebM, up to 60 seconds
            and 100 MB.
          </p>
          <div className="flex gap-3">
            {state.step === "failed" && RETRYABLE.includes(state.error) && (
              <button
                type="button"
                onClick={() => void retry.current?.()}
                className="rounded-lg border border-neutral-700 px-4 py-2 text-sm hover:bg-neutral-900"
              >
                Try again
              </button>
            )}
            <label className="cursor-pointer rounded-lg bg-white px-4 py-2 text-sm font-medium text-neutral-950 hover:bg-neutral-200 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-white">
              Choose a video
              <input
                type="file"
                accept={ACCEPTED_FILES}
                className="sr-only"
                ref={input}
                onChange={(event) => take(event.target)}
              />
            </label>
          </div>
        </>
      )}
    </section>
  );
}
