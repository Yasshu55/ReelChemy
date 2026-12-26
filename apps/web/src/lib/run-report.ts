// What one automatic edit cost and how long it took (SPEC.md §7.11), for the
// dashboard and for `pnpm runs:report`. Only sums and words. The rows come from
// db/run-reports.ts. Node loads this file without a bundler, so what it imports
// needs its ending.
import type { CallStep } from "./llm/limits";

/** The parts of an edit in which a model works, in their order. */
export const REPORT_STAGES = {
  style: "Style of the reference",
  pictures: "Pictures",
  storyboard: "Storyboard",
  plan: "Plan",
  critic: "Critic",
  better: "Better ideas",
  clips: "Clips",
  graphics: "Generated graphics",
  check: "Check and fixes",
  chat: "Chat edits",
  other: "Other AI calls",
} as const;
export type ReportStage = keyof typeof REPORT_STAGES;
/** Asked for by hand, after the edit or without it. Not in its total. */
const BY_HAND: readonly ReportStage[] = ["chat", "other"];

/** Where each kind of call belongs. A new kind has to choose here. */
const STAGE_OF: Record<CallStep, ReportStage> = {
  style: "style",
  picture: "pictures",
  storyboard: "storyboard",
  plan: "plan",
  critic: "critic",
  better: "better",
  clips: "clips",
  graphic: "graphics",
  graphic_look: "graphics",
  check: "check",
  fix: "check",
  idea: "other",
  chat: "chat",
  scene: "chat",
};

/** One row of pipeline_runs. */
export interface ReportRow {
  stage: string;
  step: string | null;
  runId: string | null;
  attemptId: string;
  provider: string;
  model: string | null;
  effort: string | null;
  status: string;
  latencyMs: number;
  uncachedInputTokens: number | null;
  cacheWriteTokens: number | null;
  cacheWriteHourTokens: number | null;
  cacheReadTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
  images: number | null;
  estimatedCostUsd: string | null;
  reportedCostUsd: string | null;
  /** When it ended. */
  createdAt: Date;
}

/** A sum that says how many of its parts are not known. */
export interface Sum {
  known: number;
  /** How many calls did not say. With any, the sum is too small. */
  missing: number;
}
const sum = (values: readonly (number | null)[]): Sum => ({
  known: values.reduce<number>((total, value) => total + (value ?? 0), 0),
  missing: values.filter((value) => value === null).length,
});

export interface CallsReport {
  calls: number;
  failed: number;
  /** Without time that two calls share. */
  timeMs: number;
  uncachedInput: Sum;
  cacheWrite: Sum;
  cacheRead: Sum;
  output: Sum;
  /** Part of the output. */
  thinking: Sum;
  images: number;
  /** By the price table. */
  cost: Sum;
  /** What Claude Code said about its calls. Null if there were none. */
  reportedCost: Sum | null;
}

/** The time in which at least one of them was at work. */
export function sharedTime(rows: readonly Pick<ReportRow, "latencyMs" | "createdAt">[]): number {
  const spans = rows.map(({ latencyMs, createdAt }) => [createdAt.getTime() - latencyMs, createdAt.getTime()] as const).sort(([a], [b]) => a - b);
  let [total, reached] = [0, -Infinity];
  for (const [from, to] of spans) {
    total += Math.max(0, to - Math.max(from, reached));
    reached = Math.max(reached, to);
  }
  return total;
}

const dollars = (value: string | null) => (value === null ? null : Number(value));
/** Before 2026-12-26 a row held several calls, and the cost was the vendor's own. */
const isOld = ({ step }: ReportRow) => step === null;

function addUp(rows: readonly ReportRow[]): CallsReport {
  const of = (read: (row: ReportRow) => number | null) => sum(rows.map(read));
  const local = rows.filter(({ provider }) => provider === "local-cli");
  return {
    calls: rows.length,
    failed: rows.filter(({ status }) => status !== "success").length,
    timeMs: sharedTime(rows),
    uncachedInput: of((row) => row.uncachedInputTokens),
    cacheWrite: of(({ cacheWriteTokens: short, cacheWriteHourTokens: hour }) => (short === null && hour === null ? null : (short ?? 0) + (hour ?? 0))),
    cacheRead: of((row) => row.cacheReadTokens),
    output: of((row) => row.outputTokens),
    thinking: of((row) => row.thinkingTokens),
    images: of((row) => row.images ?? 0).known,
    cost: of((row) => (isOld(row) ? null : dollars(row.estimatedCostUsd))),
    reportedCost: local.length === 0 ? null : sum(local.map((row) => dollars(isOld(row) ? row.estimatedCostUsd : row.reportedCostUsd))),
  };
}

/** What the video itself says. */
export interface RunFacts {
  projectId: string;
  title: string;
  tag: string | null;
  startedAt: Date;
  mode: string;
  /** Where the run is, or why it has captions only. */
  state: string;
  /** What was chosen. */
  model: string;
  style: string;
  format: string;
  sourceMs: number | null;
  finalMs: number | null;
  scenes: number | null;
  clips: number | null;
  graphics: number | null;
  faultsFound: number | null;
  faultsFixed: number | null;
  exportId: string | null;
}

export interface RunReport extends Omit<RunFacts, "exportId"> {
  efforts: string;
  stages: Record<ReportStage, CallsReport | null>;
  /** Everything but what was asked for by hand. */
  total: CallsReport;
  /** Null if the worker did not say, or did not do it. */
  worker: Record<keyof typeof WORKER_TIMES, number | null>;
  /** The time in which the worker or a model was at work on the edit. */
  workedMs: number;
}
export const WORKER_TIMES = { ingest: "Ingest, with the transcription", transcription: "Transcription", reference: "Reference video", keyframes: "Stills of the raw footage", stills: "Stills", graphics: "Drawing graphics", export: "Export" } as const;

const isAi = ({ stage }: ReportRow) => stage === "ai_plan" || stage === "ai_patch";
function stageOf({ stage, step, runId }: ReportRow): ReportStage {
  if (stage === "ai_patch") return "chat";
  // A plan that was made by hand has no run.
  if (runId === null || step === null) return "other";
  return Object.hasOwn(STAGE_OF, step) ? STAGE_OF[step as CallStep] : "other";
}
const unique = (values: readonly (string | null)[]) => [...new Set(values.filter((value) => value !== null))].sort().join(", ");

/** @param rows all rows of the project, in any order */
export function summarize({ exportId, ...facts }: RunFacts, rows: readonly ReportRow[]): RunReport {
  const calls = rows.filter(isAi);
  const names = Object.keys(REPORT_STAGES) as ReportStage[];
  const own = calls.filter((row) => !BY_HAND.includes(stageOf(row)));
  /** The attempt that counts: the last that worked, or else the last. */
  const last = (stage: string) => {
    const all = rows.filter((row) => row.stage === stage).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return all.findLast(({ status }) => status === "success") ?? all.at(-1);
  };
  const [ingest, transcription] = [last("ingest"), last("transcription")];
  const waited = (name: string) => rows.filter(({ stage, runId }) => stage === name && runId !== null);
  // Its transcription has a row of its own, and is a part of it.
  const reference = rows.findLast(({ stage, provider }) => stage === "reference" && provider === "worker");
  const [keyframes, stills, graphics] = [waited("keyframes"), waited("stills"), waited("graphic")];
  const inAll = (all: readonly ReportRow[]) => (all.length === 0 ? null : all.reduce((total, { latencyMs }) => total + latencyMs, 0));
  const exported = rows.find(({ stage, attemptId }) => stage === "render" && attemptId === exportId);
  return {
    ...facts,
    model: unique(own.map(({ model }) => model)) || facts.model,
    efforts: unique(own.map(({ effort }) => effort)),
    stages: Object.fromEntries(names.map((name) => {
      const mine = calls.filter((row) => stageOf(row) === name);
      return [name, mine.length === 0 ? null : addUp(mine)];
    })) as RunReport["stages"],
    total: addUp(own),
    worker: {
      ingest: ingest?.latencyMs ?? null,
      transcription: transcription?.latencyMs ?? null,
      reference: reference?.latencyMs ?? null,
      keyframes: inAll(keyframes),
      stills: inAll(stills),
      graphics: inAll(graphics),
      export: exported?.latencyMs ?? null,
    },
    workedMs: sharedTime([...own, ...keyframes, ...stills, ...graphics, ...[ingest, reference, exported].filter((row) => row !== undefined)]),
  };
}

/* ---------------------------------- Words ---------------------------------- */

const NONE = "–";
export const showTime = (ms: number | null) => {
  if (ms === null) return NONE;
  const seconds = Math.round(ms / 1_000);
  return seconds < 60 ? `${(ms / 1_000).toFixed(1)} s` : `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
};
/** Never looks complete if it is not. */
function showSum({ known, missing }: Sum, calls: number, show: (value: number) => string): string {
  if (missing === 0) return show(known);
  return missing === calls ? "unknown" : `at least ${show(known)} (${missing} of ${calls} calls unknown)`;
}
const showCost = (cost: Sum, calls: number) => showSum(cost, calls, (value) => `$${value.toFixed(4)}`);
const showTokens = (tokens: Sum, calls: number) => showSum(tokens, calls, (value) => value.toLocaleString("en-US"));
const show = (value: number | string | null) => (value === null || value === "" ? NONE : String(value));

export interface ReportLine {
  label: string;
  /** Opens a new part of the table. */
  isHead?: boolean;
  cells: string[];
}

/** One column for each run, so that they can be compared line by line. */
export function toLines(reports: readonly RunReport[]): ReportLine[] {
  const line = (label: string, read: (report: RunReport) => string): ReportLine => ({ label, cells: reports.map(read) });
  const head = (label: string): ReportLine => ({ label, isHead: true, cells: reports.map(() => "") });
  const ofCalls = (read: (calls: CallsReport) => string) => (calls: CallsReport | null) => (calls === null || calls.calls === 0 ? NONE : read(calls));
  const cost = ofCalls((all) => showCost(all.cost, all.calls));
  const used = (Object.keys(REPORT_STAGES) as ReportStage[]).filter((name) => reports.some(({ stages }) => stages[name] !== null));
  const total = (label: string, read: (calls: CallsReport) => string) => line(label, (report) => ofCalls(read)(report.total));
  return [
    line("Video", ({ title }) => title),
    line("Started", ({ startedAt }) => `${startedAt.toISOString().slice(0, 16).replace("T", " ")} UTC`),
    line("State", ({ state }) => state),
    line("Model", ({ model }) => model),
    line("Effort", ({ efforts }) => show(efforts)),
    line("Style", ({ style }) => style),
    line("Format", ({ format }) => format),
    line("Length before", ({ sourceMs }) => showTime(sourceMs)),
    line("Length after", ({ finalMs }) => showTime(finalMs)),
    head("The whole edit, without what was asked for by hand"),
    total("Cost by the price table", ({ cost: all, calls }) => showCost(all, calls)),
    total("Cost that Claude Code reports", ({ reportedCost, calls }) => (reportedCost ? showCost(reportedCost, calls) : NONE)),
    line("Time at work", ({ workedMs }) => showTime(workedMs)),
    total("AI calls", ({ calls, failed }) => (failed > 0 ? `${calls}, ${failed} failed` : String(calls))),
    total("Input, not cached", ({ uncachedInput, calls }) => showTokens(uncachedInput, calls)),
    total("Written to the cache", ({ cacheWrite, calls }) => showTokens(cacheWrite, calls)),
    total("Read from the cache", ({ cacheRead, calls }) => showTokens(cacheRead, calls)),
    total("Output", ({ output, calls }) => showTokens(output, calls)),
    total("Of it thinking", ({ thinking, calls }) => showTokens(thinking, calls)),
    total("Pictures sent", ({ images }) => String(images)),
    head("Cost of each step"),
    ...used.map((name) => line(REPORT_STAGES[name], ({ stages }) => cost(stages[name]))),
    head("Time of each step"),
    ...used.map((name) => line(REPORT_STAGES[name], ({ stages }) => showTime(stages[name]?.timeMs ?? null))),
    head("Time of the worker"),
    ...(Object.keys(WORKER_TIMES) as (keyof typeof WORKER_TIMES)[]).map((name) => line(WORKER_TIMES[name], ({ worker }) => showTime(worker[name]))),
    head("In the video"),
    line("Scenes", ({ scenes }) => show(scenes)),
    line("Clips", ({ clips }) => show(clips)),
    line("Generated graphics", ({ graphics }) => show(graphics)),
    line("Faults found", ({ faultsFound }) => show(faultsFound)),
    line("Faults fixed", ({ faultsFixed }) => show(faultsFixed)),
  ];
}

/** Runs with the same tag stand side by side. Those without one come last. */
export function byTag(reports: readonly RunReport[]): { tag: string | null; reports: RunReport[] }[] {
  const tags = [...new Set(reports.map(({ tag }) => tag))].sort((a, b) => Number(a === null) - Number(b === null));
  const order = (a: RunReport, b: RunReport) => a.model.localeCompare(b.model) || a.startedAt.getTime() - b.startedAt.getTime();
  return tags.map((tag) => ({ tag, reports: reports.filter((one) => one.tag === tag).sort(order) }));
}

/** A title comes from the user, and must not control the terminal. */
const plain = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, " ");
const MAX_CELL = 44;

export function toTable(reports: readonly RunReport[]): string {
  const rows = toLines(reports).map(({ cells, ...line }) => ({ ...line, cells: cells.map((cell) => (plain(cell).length > MAX_CELL ? `${plain(cell).slice(0, MAX_CELL - 1)}…` : plain(cell))) }));
  const first = Math.max(...rows.filter(({ isHead }) => !isHead).map(({ label }) => label.length));
  const widths = reports.map((_, index) => Math.max(...rows.map(({ cells }) => cells[index]!.length)));
  return rows
    .map(({ label, isHead, cells }) => (isHead ? `\n${label}` : [label.padEnd(first), ...cells.map((cell, index) => cell.padEnd(widths[index]!))].join("  ").trimEnd()))
    .join("\n");
}

/** Spreadsheets run a cell that begins like a formula, so such a text gets a quote before it. */
function csvCell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[\s]*[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** One line for each run. Next to each sum is how many calls are missing in it. */
export function toCsv(reports: readonly RunReport[]): string {
  const ofCalls = (name: string, calls: CallsReport | null): [string, number | null][] => [
    [`${name}_calls`, calls?.calls ?? 0],
    [`${name}_calls_failed`, calls?.failed ?? 0],
    [`${name}_time_ms`, calls?.timeMs ?? 0],
    ...(["uncachedInput", "cacheWrite", "cacheRead", "output", "thinking"] as const).flatMap((key): [string, number | null][] => {
      const column = `${name}_${key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)}_tokens`;
      return [[`${column}_known`, calls?.[key].known ?? 0], [`${column}_calls_unknown`, calls?.[key].missing ?? 0]];
    }),
    [`${name}_images`, calls?.images ?? 0],
    [`${name}_cost_usd_known`, calls ? Number(calls.cost.known.toFixed(6)) : 0],
    [`${name}_cost_calls_unknown`, calls?.cost.missing ?? 0],
    [`${name}_reported_cost_usd_known`, calls?.reportedCost ? Number(calls.reportedCost.known.toFixed(6)) : null],
    [`${name}_reported_cost_calls_unknown`, calls?.reportedCost?.missing ?? null],
  ];
  const rows = reports.map((report): [string, string | number | null][] => [
    ["tag", report.tag],
    ["project_id", report.projectId],
    ["title", report.title],
    ["started_at", report.startedAt.toISOString()],
    ["state", report.state],
    ["mode", report.mode],
    ["model", report.model],
    ["effort", report.efforts],
    ["style", report.style],
    ["format", report.format],
    ["source_ms", report.sourceMs],
    ["final_ms", report.finalMs],
    ["worked_ms", report.workedMs],
    ...ofCalls("total", report.total),
    ...(Object.keys(REPORT_STAGES) as ReportStage[]).flatMap((name) => ofCalls(name, report.stages[name])),
    ...Object.entries(report.worker).map(([name, ms]): [string, number | null] => [`worker_${name}_ms`, ms]),
    ["scenes", report.scenes],
    ["clips", report.clips],
    ["generated_graphics", report.graphics],
    ["faults_found", report.faultsFound],
    ["faults_fixed", report.faultsFixed],
  ]);
  const names = rows[0]?.map(([name]) => name) ?? [];
  return `${[names, ...rows.map((row) => row.map(([, value]) => csvCell(value)))].map((cells) => cells.join(",")).join("\r\n")}\r\n`;
}
