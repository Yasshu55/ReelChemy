// What the dashboard says about an automatic edit, step by step.
import { usedAssets } from "@reelchemy/edl";
import { describeFailure } from "./ingest-client";
import type { Project } from "./project-client";
import { describeExportFailure, type ExportState } from "./render-client";
import { describeNote } from "./start-client";

export interface Step {
  label: string;
  state: "done" | "now" | "later";
}
export interface RunProgress {
  steps: Step[];
  /** Only while something goes on. Then the page asks again. */
  isRunning: boolean;
  /** Of the export. Null before it. */
  percent: number | null;
  failure: { message: string; /** What can be repeated. Null if only a new file helps. */ retry: "ingest" | "run" | null } | null;
  /** The video is there, but with less than was asked for. */
  note: string | null;
  videoUrl: string | null;
}

/** The number of the step that goes on. A run in the wrong order cannot happen. */
const POSITION = { waiting: 0, pictures: 1, planning: 2, clips: 3, saving: 4, export: 5, rendering: 5, failed: 0 } as const;

export function describeRun({ status, errorCode, run }: Pick<Project, "status" | "errorCode" | "run">, render: ExportState | null): RunProgress {
  const isDone = render?.status === "completed" && render.downloadUrl !== null;
  const wasFailed = status === "failed" || run?.step === "failed" || render?.status === "failed";
  const at = status !== "ready" ? 0 : POSITION[run?.step ?? "waiting"];
  const all = [
    { at: 0, label: "Listening to your words" },
    ...(run?.mode === "full"
      ? [
          { at: 1, label: "Looking at your pictures" },
          { at: 2, label: "Planning the edit" },
          ...(run.footage ? [{ at: 3, label: "Finding clips" }] : []),
          { at: 4, label: "Putting it together" },
        ]
      : []),
    { at: 5, label: "Making the MP4" },
  ];
  // Between ingest and the first step nothing else is shown as going on.
  const steps = all.map(({ at: own, label }): Step => ({ label, state: isDone || own < at ? "done" : own === at && !wasFailed ? "now" : "later" }));

  let failure: RunProgress["failure"] = null;
  if (status === "uploading") {
    failure = { message: "This video was not processed yet.", retry: "ingest" };
  } else if (status === "failed") {
    const { message, canRetry } = describeFailure(errorCode);
    failure = { message, retry: canRetry ? "ingest" : null };
  } else if (run?.step === "failed" || render?.status === "failed") {
    failure = { message: describeExportFailure(render?.errorCode ?? run?.errorCode ?? null), retry: "run" };
  }
  return {
    steps,
    isRunning: !isDone && !wasFailed && status !== "uploading",
    percent: run?.step === "rendering" && !isDone ? (render?.progressPct ?? 0) : null,
    failure,
    note: run?.note ? describeNote(run.note) : null,
    videoUrl: isDone ? render.downloadUrl : null,
  };
}

/** Who made the library files that the video shows. For the text of the post. */
export function creditsOf({ assets, current }: Pick<Project, "assets" | "current">): { credit: string; url: string | null }[] {
  const used = new Set(current ? usedAssets(current.edl).map(({ assetId }) => assetId) : []);
  const shown = assets.filter(({ id, credit }) => used.has(id) && credit !== null);
  return shown
    .map(({ credit, sourceUrl }) => ({ credit: credit!, url: sourceUrl }))
    .filter(({ credit }, index, list) => list.findIndex((one) => one.credit === credit) === index);
}
