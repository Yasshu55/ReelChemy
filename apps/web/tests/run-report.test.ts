// The prices, the sums of one automatic edit, and the script that prints them.
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readOptions, report } from "../../../scripts/runs-report.ts";
import { createUploadProject } from "../src/db/projects.ts";
import { saveRun } from "../src/db/runs.ts";
import { pipelineRuns, users } from "../src/db/schema.ts";
import { costOf } from "../src/lib/llm/prices.ts";
import type { ModelRun } from "../src/lib/llm/run.ts";
import { type LlmUsage, NO_USAGE } from "../src/lib/llm/types.ts";
import { byTag, type ReportRow, type RunFacts, sharedTime, summarize, toCsv, toLines, toTable } from "../src/lib/run-report.ts";
import { recordModelRun } from "../src/lib/telemetry.ts";
import { createTestDb } from "./pglite.ts";

const now = Date.parse("2026-12-26T12:00:00Z");
const million = 1_000_000;
const usage = (changes: Partial<LlmUsage>): LlmUsage => ({ ...NO_USAGE, uncachedInputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, ...changes });

describe("the price table", () => {
  it.each([
    ["claude-sonnet-5-6", [2, 2.5, 4, 0.1, 10]],
    ["claude-opus-5-6", [4, 5, 8, 0.2, 20]],
  ])("has the prices of 2026-12-26 for %s", (model, prices) => {
    const fields = ["uncachedInputTokens", "cacheWriteTokens", "cacheWriteHourTokens", "cacheReadTokens", "outputTokens"] as const;
    expect(fields.map((field) => costOf(model, usage({ [field]: million }), now))).toEqual(prices);
    expect(costOf(model, usage(Object.fromEntries(fields.map((field) => [field, 1_000]))), now)).toBeCloseTo(prices.reduce((a, b) => a + b, 0) / 1_000, 9);
  });

  it("does not guess", () => {
    const some = usage({ uncachedInputTokens: 1_000, outputTokens: 10 });
    for (const model of ["m-1", "sonnet", "constructor"]) expect(costOf(model, some, now)).toBeNull();
    // Without a count that is billed.
    for (const field of ["uncachedInputTokens", "cacheWriteTokens", "outputTokens"] as const) {
      expect(costOf("claude-sonnet-5-6", { ...some, [field]: null }, now)).toBeNull();
    }
    // Beyond the size for which the row was read.
    expect(costOf("gpt-4.1", usage({ uncachedInputTokens: 200_000, cacheReadTokens: 72_001 }), now)).toBeNull();
    // This vendor has no hourly price here.
    expect(costOf("gpt-6-luna", usage({ cacheWriteHourTokens: 1 }), now)).toBeNull();
  });

  it("takes the price of the day", () => {
    const some = usage({ outputTokens: million, cacheWriteTokens: null });
    expect(costOf("gemini-3.8-flash", some, now)).toBe(3.75);
    expect(costOf("gemini-3.8-flash", some, Date.parse("2027-01-01T00:00:00Z"))).toBe(7.5);
    // From this day another price holds, which is not in the table.
    expect(costOf("gemini-4-neon", some, Date.parse("2027-01-11T23:59:59Z"))).toBe(15);
    expect(costOf("gemini-4-neon", some, Date.parse("2027-01-12T00:00:00Z"))).toBeNull();
  });
});

const facts: RunFacts = {
  projectId: "p1", title: "Invoices", tag: "t", startedAt: new Date(now), mode: "full", state: "exported", model: "sonnet", style: "paper", format: "vertical",
  sourceMs: 60_000, finalMs: 50_000, scenes: 4, clips: 1, graphics: 0, faultsFound: 2, faultsFixed: 1, exportId: "e2",
};
const row = (changes: Partial<ReportRow>): ReportRow => ({
  stage: "ai_plan", step: "plan", runId: "r1", attemptId: randomUUID(), provider: "anthropic", model: "claude-sonnet-5-6", effort: "high", status: "success", latencyMs: 10_000,
  uncachedInputTokens: 100, cacheWriteTokens: 10, cacheWriteHourTokens: 0, cacheReadTokens: 1_000, outputTokens: 50, thinkingTokens: 20, images: 0,
  estimatedCostUsd: "0.010000", reportedCostUsd: null, createdAt: new Date(now + 10_000), ...changes,
});

describe("the summary of a run", () => {
  it("counts shared time once", () => {
    const at = (from: number, to: number) => ({ latencyMs: to - from, createdAt: new Date(to) });
    expect(sharedTime([])).toBe(0);
    expect(sharedTime([at(0, 10), at(5, 12), at(6, 7), at(20, 25)])).toBe(17);
  });

  it("puts each call where it belongs, and leaves out what was asked for by hand", () => {
    const result = summarize(facts, [
      row({ step: "picture", images: 1 }), row({ step: "storyboard" }), row({}), row({ status: "error" }), row({ step: "critic" }), row({ step: "better" }),
      row({ step: "clips", images: 4 }), row({ step: "graphic" }), row({ step: "graphic_look", images: 3 }), row({ step: "check", images: 12 }), row({ step: "fix" }),
      row({ stage: "ai_patch", step: "chat", runId: null }), row({ stage: "ai_patch", step: "scene", runId: null }),
      row({ step: "idea", runId: null }), row({ runId: null }),
    ]);
    const counts = Object.fromEntries(Object.entries(result.stages).map(([name, stage]) => [name, stage?.calls ?? 0]));
    expect(counts).toEqual({ style: 0, pictures: 1, storyboard: 1, plan: 2, critic: 1, better: 1, clips: 1, graphics: 2, check: 2, chat: 2, other: 2 });
    expect(result.total).toMatchObject({ calls: 11, failed: 1, images: 20, cost: { known: expect.closeTo(0.11, 9), missing: 0 }, uncachedInput: { known: 1_100, missing: 0 } });
  });

  it("keeps the times of the worker apart, and takes the attempt that worked", () => {
    const other = { step: null, runId: null, model: null, estimatedCostUsd: null };
    const at = (seconds: number) => new Date(now + seconds * 1_000);
    const { worker, total, workedMs } = summarize(facts, [
      row({ ...other, stage: "ingest", status: "error", latencyMs: 1_000, createdAt: at(1) }),
      row({ ...other, stage: "ingest", latencyMs: 30_000, createdAt: at(40) }),
      row({ ...other, stage: "transcription", latencyMs: 12_000, createdAt: at(40) }),
      row({ ...other, stage: "keyframes", runId: "r1", latencyMs: 2_000, createdAt: at(43) }),
      row({ ...other, stage: "stills", runId: "r1", latencyMs: 5_000, createdAt: at(50) }),
      row({ ...other, stage: "stills", runId: "r1", latencyMs: 4_000, createdAt: at(60) }),
      row({ ...other, stage: "graphic", runId: "r1", latencyMs: 3_000, createdAt: at(55) }),
      row({ ...other, stage: "graphic", runId: "r1", status: "error", latencyMs: 20_000, createdAt: at(58) }),
      row({ ...other, stage: "render", attemptId: "e1", latencyMs: 99_000, createdAt: at(200) }),
      row({ ...other, stage: "render", attemptId: "e2", latencyMs: 70_000, createdAt: at(300) }),
    ]);
    expect(worker).toEqual({ ingest: 30_000, transcription: 12_000, reference: null, keyframes: 2_000, stills: 9_000, graphics: 23_000, export: 70_000 });
    expect(total.calls).toBe(0);
    // The transcription is a part of the ingest.
    // One graphic was begun before it ended here, next to the keyframes, and no second counts twice.
    expect(workedMs).toBe(120_000);
  });

  it("never lets a sum look complete if a call did not say what it used", () => {
    const line = (label: string, rows: ReportRow[]) => toLines([summarize(facts, rows)]).find((one) => one.label === label)!.cells[0];
    const unknown = row({ estimatedCostUsd: null, outputTokens: null });
    expect(line("Cost by the price table", [row({}), row({})])).toBe("$0.0200");
    expect(line("Cost by the price table", [row({}), unknown, unknown])).toBe("at least $0.0100 (2 of 3 calls unknown)");
    expect(line("Cost by the price table", [unknown])).toBe("unknown");
    expect(line("Output", [row({}), unknown])).toBe("at least 50 (1 of 2 calls unknown)");
    expect(line("Cost by the price table", [])).toBe("–");
    expect(line("Cost that Claude Code reports", [row({})])).toBe("–");
    expect(line("Cost that Claude Code reports", [row({ provider: "local-cli", reportedCostUsd: "0.3" }), row({ provider: "local-cli" })])).toBe("at least $0.3000 (1 of 2 calls unknown)");
    // An old row held several calls and the tool's own figure.
    const old = row({ step: null, provider: "local-cli", estimatedCostUsd: "0.5" });
    expect(summarize(facts, [old]).stages.other).toMatchObject({ cost: { known: 0, missing: 1 }, reportedCost: { known: 0.5, missing: 0 } });
  });

  it("puts runs with one tag side by side, and those without at the end", () => {
    const of = (tag: string | null, model: string) => summarize({ ...facts, tag, model }, []);
    const groups = byTag([of(null, "a"), of("x", "sonnet"), of("y", "a"), of("x", "opus")]);
    expect(groups.map(({ tag, reports }) => [tag, reports.map(({ model }) => model)])).toEqual([["x", ["opus", "sonnet"]], ["y", ["a"]], [null, ["a"]]]);
    const table = toTable(groups[0]!.reports);
    expect(table).toMatch(/^Model +opus +sonnet$/m);
  });

  it("writes a table and a CSV in which a title cannot do harm", () => {
    const titles = ['=HYPERLINK("https://evil.example")', "+1", "-1", "@a", " =1", "a\u001b[2Jb", 'He said "a,b"\nand left'];
    const reports = titles.map((title) => summarize({ ...facts, title }, [row({})]));
    expect(toTable(reports)).not.toContain("\u001b");
    const csv = toCsv(reports);
    const cells = ['"\'=HYPERLINK(""https://evil.example"")"', "'+1", "'-1", "'@a", "' =1", '"He said ""a,b""\nand left"'];
    for (const cell of cells) expect(csv).toContain(`,p1,${cell},`);
    const [names, first] = csv.split("\r\n").map((line) => line.split(","));
    expect(first).toHaveLength(names!.length);
    const value = (name: string) => first![names!.indexOf(name)];
    expect([value("tag"), value("total_cost_usd_known"), value("total_cost_calls_unknown"), value("plan_cache_read_tokens_known"), value("worker_export_ms")]).toEqual(["t", "0.01", "0", "1000", ""]);
  });
});

describe("the script", async () => {
  const { client, db } = await createTestDb();
  const folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-report-"));
  afterAll(async () => {
    await client.close();
    await rm(folder, { recursive: true, force: true });
  });
  const csv = path.join(folder, "report.csv");

  it("reads its options strictly", () => {
    expect(readOptions(["--tag", "a", "--csv", csv, "--limit", "7"])).toEqual({ tag: "a", csv, limit: 7 });
    expect(readOptions([])).toMatchObject({ tag: undefined, limit: 50 });
    for (const bad of [["--limit", "0"], ["--limit", "x"], ["--csv", ".env.local"], ["--what"]]) expect(() => readOptions(bad)).toThrow();
  });

  it("prints a comparison and writes the CSV", async () => {
    expect(await report(db, readOptions(["--csv", csv]))).toBe("There are no automatic edits yet.");
    const userId = randomUUID();
    await db.insert(users).values({ id: userId, email: "a@report.test" });
    for (const model of ["sonnet", "opus"]) {
      const { id: projectId } = await createUploadProject(db, { userId, title: "Invoices", extension: "mp4", expectedBytes: 1 });
      await saveRun(db, { userId, projectId }, { mode: "full", model, pace: "gentle", format: "auto", style: "paper", footage: false, wish: null, tag: "clip 1", referenceStyleId: null });
      const call = { step: "plan", startedAt: now, latencyMs: 1_500, usage: usage({ uncachedInputTokens: 1_000, outputTokens: 1_000 }), images: 0, retry: 0, errorCode: null } as const;
      const run: ModelRun = { calls: [call, { ...call, usage: NO_USAGE, errorCode: "llm_timeout" }], latencyMs: 3_000, usage: NO_USAGE, schemaValidFirstPass: true, repairs: 0 };
      await recordModelRun(db, { stage: "ai_plan", userId, projectId, attemptId: randomUUID(), runId: randomUUID() }, { name: "anthropic", model: `claude-${model}-5-6`, effort: "high" }, run, "llm_timeout");
    }
    const [failed] = (await db.select().from(pipelineRuns)).filter(({ status }) => status === "error");
    expect(failed).toMatchObject({ errorCode: "llm_timeout", schemaValidFirstPass: null, estimatedCostUsd: null, inputTokens: null, createdAt: new Date(now + 1_500) });

    const text = await report(db, readOptions(["--csv", csv, "--tag", "clip 1"]));
    expect(text).toContain("== clip 1 ==");
    expect(text).toMatch(/^Model +claude-opus-5-6 +claude-sonnet-5-6$/m);
    expect(text).toMatch(/^Cost by the price table +at least \$0\.0240 \(1 of 2 calls unknown\) +at least \$0\.0120 \(1 of 2 calls unknown\)$/m);
    expect((await readFile(csv, "utf8")).trim().split("\r\n")).toHaveLength(3);
    expect(await report(db, readOptions(["--csv", csv, "--tag", "other"]))).toBe("No automatic edit has this tag.");
  });
});
