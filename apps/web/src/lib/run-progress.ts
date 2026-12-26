// What the dashboard says about an automatic edit, step by step.
import { type EdlV1, usedAssets } from "@reelchemy/edl";
import type { EditChecks } from "./check";
import type { ClipSearch } from "./footage";
import { describeFailure } from "./ingest-client";
import type { Project } from "./project-client";
import { describeExportFailure, type ExportState } from "./render-client";
import { describeChecks } from "./render-checks";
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
  /** What the last look at the edit found. Null if there was none. */
  checked: string | null;
  /** What was measured in the finished file and is not as it should be. */
  warnings: string[];
  videoUrl: string | null;
}

/** The number of the step that goes on. A run in the wrong order cannot happen. */
const POSITION = { waiting: 0, style: 0.5, pictures: 1, storyboard: 2, planning: 3, clips: 4, graphics: 5, checking: 6, saving: 7, export: 8, rendering: 8, failed: 0 } as const;

export function describeRun({ status, errorCode, run }: Pick<Project, "status" | "errorCode" | "run">, render: ExportState | null): RunProgress {
  const isDone = render?.status === "completed" && render.downloadUrl !== null;
  const wasFailed = status === "failed" || run?.step === "failed" || render?.status === "failed";
  const at = status !== "ready" ? 0 : POSITION[run?.step ?? "waiting"];
  const all = [
    { at: 0, label: "Listening to your words" },
    ...(run?.hasReference ? [{ at: 0.5, label: "Learning the style of your reference video" }] : []),
    ...(run?.mode === "full"
      ? [
          { at: 1, label: "Looking at your pictures" },
          { at: 2, label: "Understanding your speech" },
          { at: 3, label: "Planning and improving the edit" },
          ...(run.footage ? [{ at: 4, label: "Finding clips" }] : []),
          // Most edits have none.
          ...(run.step === "graphics" ? [{ at: 5, label: "Drawing motion graphics" }] : []),
          { at: 6, label: "Looking at the result" },
          { at: 7, label: "Putting it together" },
        ]
      : []),
    { at: 8, label: "Making the MP4" },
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
    checked: isDone && run?.checks ? describeLook(run.checks) : null,
    warnings: isDone && render.checks ? describeChecks(render.checks) : [],
    videoUrl: isDone ? render.downloadUrl : null,
  };
}

const SKIPPED = {
  no_eyes: "The chosen AI model cannot see pictures, so nobody looked at the finished edit. Please watch it before you publish it.",
  no_stills: "The finished edit could not be looked at this time. Please watch it before you publish it.",
  no_answer: "The finished edit could not be looked at this time. Please watch it before you publish it.",
} as const;

export function describeLook({ skipped, stills, found, fixed }: EditChecks): string {
  if (skipped) return SKIPPED[skipped];
  const looked = `The AI looked at ${stills === 1 ? "one picture" : `${stills} pictures`} of the finished edit`;
  if (found === 0) return `${looked} and found nothing wrong.`;
  const problems = found === 1 ? "one problem" : `${found} problems`;
  if (fixed >= found) return `${looked}, found ${problems} and fixed ${found === 1 ? "it" : "them"}.`;
  return `${looked} and found ${problems}. ${fixed === 0 ? "None" : fixed === 1 ? "One" : fixed} could be fixed, so please watch the video before you publish it.`;
}

/** One line about a clip that was looked for in Wikimedia. */
export function describeClip({ outcome, why, options }: ClipSearch): string {
  const seen = options.filter(({ state }) => state !== "unseen").length;
  const reason = why ? ` ${why}` : "";
  if (outcome === "no_answer") return "Wikimedia gave no answer, so there was nothing to choose from.";
  if (outcome === "nothing") return "Wikimedia had nothing for these words.";
  if (outcome === "failed") return `The AI chose one, but it could not be downloaded.${reason}`;
  if (outcome === "chosen") return `The AI chose one of ${seen}.${reason}`;
  if (seen === 0) return "The pictures could not be loaded, so the AI saw none of them.";
  return `The AI used none of ${seen}.${reason}`;
}

export interface Credit {
  credit: string;
  url: string | null;
}

/** Who made the library files that the video shows. For the text of the post. */
export function creditsOf({ assets, current }: Pick<Project, "assets"> & { current: { edl: EdlV1 } | null }): Credit[] {
  const used = new Set(current ? usedAssets(current.edl).map(({ assetId }) => assetId) : []);
  const shown = assets.filter(({ id, credit }) => used.has(id) && credit !== null);
  // Two files of one author are two credits, because each has its own page. The
  // older library, Coverr, asks for one line only.
  const keyOf = ({ credit, url }: Credit) => (url?.startsWith("https://commons.wikimedia.org/") ? `${credit} ${url}` : credit);
  return shown
    .map(({ credit, sourceUrl }) => ({ credit: credit!, url: sourceUrl }))
    .filter((one, index, list) => list.findIndex((other) => keyOf(other) === keyOf(one)) === index);
}

/** One line each, with the page of the file. */
export const creditLines = (credits: readonly Credit[]) => credits.map(({ credit, url }) => (url ? `${credit}: ${url}` : credit)).join("\n");
