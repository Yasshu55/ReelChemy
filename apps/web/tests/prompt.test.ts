// AI edits on an in-process Postgres with a stand-in model. Nothing leaves
// this machine.
import { randomUUID } from "node:crypto";
import type { EdlOperation } from "@reelchemy/edl";
import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pipelineRuns, projects, rateLimits } from "../src/db/schema.ts";
import type { EditState } from "../src/db/versions.ts";
import { savePromptEdit } from "../src/lib/edits.ts";
import { respond } from "../src/lib/http.ts";
import { LlmError, type LlmProvider, type LlmRequest, type LlmUsage } from "../src/lib/llm/index.ts";
import { NO_USAGE } from "../src/lib/llm/types.ts";
import { fakeEnv } from "./fixtures.ts";
import { historyTools, patchOf, setText } from "./history.ts";
import { createTestDb } from "./pglite.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
afterAll(() => client.close());
const { readyProject, newUser, head, edit, move, row, versionsOf } = historyTools(env, db);
type Project = Awaited<ReturnType<typeof readyProject>>;

const usage: LlmUsage = { ...NO_USAGE, uncachedInputTokens: 200, cacheReadTokens: 700, outputTokens: 40, reportedCostUsd: 0.0004 };
type Reply = string | object | LlmError | (() => Promise<string>);
/** Answers each call in turn, and keeps what it was asked. */
function model(...replies: Reply[]) {
  const calls: LlmRequest[] = [];
  const llm: LlmProvider = {
    name: "stand-in",
    model: "m-1",
    effort: "high",
    async generate(request) {
      // The list grows later, so keep it as it was.
      calls.push({ ...request, messages: [...request.messages] });
      const reply = replies[calls.length - 1];
      if (reply === undefined) throw new Error("unexpected call");
      if (reply instanceof LlmError) throw reply;
      const text =
        typeof reply === "function" ? await reply() : typeof reply === "string" ? reply : JSON.stringify(reply);
      return { text, usage, latencyMs: 100 };
    },
  };
  return { llm, calls };
}

async function ask(
  project: Pick<Project, "id" | "user">,
  llm: LlmProvider | null,
  body: Record<string, unknown> = {},
  origin = env.APP_ORIGIN,
) {
  const request = new Request(`${env.APP_ORIGIN}/api/projects/${project.id}/edl/prompt`, {
    method: "POST",
    headers: { origin, cookie: project.user.cookie },
    body: JSON.stringify({
      requestId: randomUUID(),
      expectedVersionId: await head(project.id),
      prompt: "Fix the second word",
      ...body,
    }),
  });
  const response = await respond(() => savePromptEdit(request, project.id, { env, db, llm }));
  const answer = (await response.json()) as EditState & { error?: string; summary?: string };
  return { status: response.status, ...answer };
}
const runsOf = (project: Pick<Project, "id">) =>
  db
    .select()
    .from(pipelineRuns)
    .where(eq(pipelineRuns.projectId, project.id))
    .orderBy(asc(pipelineRuns.retryCount))
    .then((runs) => runs.filter((run) => run.stage === "ai_patch"));

const warn = vi.spyOn(console, "warn");
beforeEach(() => {
  warn.mockReset().mockImplementation(() => undefined);
});
afterEach(() => vi.clearAllMocks());

/** Nothing was saved, and the project is where it was. */
async function expectUntouched(project: Project) {
  expect(await versionsOf(project.id)).toHaveLength(1);
  expect(await row(project.id)).toMatchObject({ currentEdlVersionId: project.first, redoIds: [] });
}

describe("a request that works", () => {
  it("saves one version, with its prompt, model and usage", async () => {
    const project = await readyProject();
    const patch = patchOf(setText("Hello"));
    const { llm, calls } = model(patch);
    const requestId = randomUUID();
    const saved = await ask(project, llm, { requestId, prompt: "  Fix the second word " });
    expect(saved).toMatchObject({
      status: 200,
      summary: "Test edit",
      canUndo: true,
      canRedo: false,
      current: { versionNumber: 2 },
    });
    expect(saved.current.edl.words[1]?.text).toBe("Hello");
    expect(calls).toHaveLength(1);
    expect((await versionsOf(project.id)).find((v) => v.versionNumber === 2)).toMatchObject({
      requestId,
      parentVersionId: project.first,
      source: "ai_prompt",
      promptText: "Fix the second word",
      modelUsed: "m-1",
      patchJson: patch,
      edlJson: saved.current.edl,
    });
    expect(await runsOf(project)).toMatchObject([
      {
        userId: project.user.id,
        provider: "stand-in",
        model: "m-1",
        status: "success",
        errorCode: null,
        latencyMs: 100,
        step: "chat",
        effort: "high",
        runId: null,
        images: 0,
        inputTokens: 900,
        uncachedInputTokens: 200,
        cacheReadTokens: 700,
        cacheWriteTokens: null,
        outputTokens: 40,
        thinkingTokens: null,
        // The table does not know this model, so only the tool's own figure stands.
        estimatedCostUsd: null,
        reportedCostUsd: "0.000400",
        schemaValidFirstPass: true,
        retryCount: 0,
      },
    ]);
    // It undoes like any other edit.
    const undone = await move(project, "undo");
    expect(undone.current.versionId).toBe(project.first);
  });

  it("shows the model IDs, texts and style, but no times and nothing private", async () => {
    const project = await readyProject();
    const { llm, calls } = model(patchOf(setText("x")));
    await ask(project, llm, { prompt: "Make it blue" });
    const { system, messages } = calls[0]!;
    expect(system).toContain("JSON Schema");
    for (const op of ["update_caption_style", "set_segment_deleted", "add_sfx"]) {
      expect(system).toContain(op);
    }
    // It may decline, so the schema it sees must allow an empty list.
    expect(system).not.toContain('"minItems":1,"maxItems":25');
    expect(system).toContain('"maxItems":25');
    expect(messages).toHaveLength(1);
    const text = messages[0]!.content;
    const [, json = "", request] = /^Current edit:\n(.*)\n\nRequest:\n(.*)$/s.exec(text) ?? [];
    expect(request).toBe("Make it blue");
    const shown = JSON.parse(json) as { parts: { segmentId: string; words: string[][] }[] };
    const { edlJson } = (await versionsOf(project.id)).find((v) => v.versionNumber === 1)!;
    expect(shown.parts.flatMap(({ words }) => words).map(([id, word]) => [id, word])).toEqual(
      edlJson.words.map(({ id, text }) => [id, text]),
    );
    expect(shown.parts.map(({ segmentId }) => segmentId)).toEqual(edlJson.keepSegments.map(({ id }) => id));
    expect(shown).toMatchObject({ captionStyle: edlJson.captionStyle });
    expect(json).not.toMatch(/startMs|endMs|confidence/);
    for (const secret of [project.id, project.user.id, project.first, "http"]) {
      expect(system + text).not.toContain(secret);
    }
  });
});

describe("before any model call", () => {
  it("refuses bad requests, strangers and other sites", async () => {
    const project = await readyProject();
    const { llm, calls } = model();
    for (const body of [
      { prompt: "x".repeat(501) },
      { prompt: "   " },
      { prompt: 5 },
      { requestId: "1" },
      { patch: patchOf(setText("x")) },
    ]) {
      expect(await ask(project, llm, body)).toMatchObject({ status: 400, error: "invalid_request" });
    }
    const stranger = { id: project.id, user: await newUser() };
    expect(await ask(stranger, llm)).toMatchObject({ status: 404 });
    expect(await ask({ ...stranger, user: { id: randomUUID(), cookie: "" } }, llm)).toMatchObject({ status: 401 });
    expect(await ask(project, llm, {}, "https://evil.example")).toMatchObject({ status: 403 });
    expect(await ask(project, null)).toMatchObject({ status: 503, error: "ai_not_configured" });
    expect(calls).toEqual([]);
    await expectUntouched(project);
    expect(await runsOf(project)).toEqual([]);
  });

  it("accepts exactly 500 characters", async () => {
    const project = await readyProject();
    const { llm } = model(patchOf(setText("x")));
    expect(await ask(project, llm, { prompt: "x".repeat(500) })).toMatchObject({ status: 200 });
  });

  it("refuses an old version and expired files", async () => {
    const project = await readyProject();
    await edit(project, patchOf(setText("newer")));
    const { llm, calls } = model();
    expect(await ask(project, llm, { expectedVersionId: project.first })).toMatchObject({
      status: 409,
      error: "stale_version",
    });
    await db
      .update(projects)
      .set({ mediaExpiresAt: new Date(Date.now() - 1_000) })
      .where(eq(projects.id, project.id));
    expect(await ask(project, llm)).toMatchObject({ status: 410, error: "media_expired" });
    expect(calls).toEqual([]);
  });

  it("limits each user, across projects, without touching others", async () => {
    const [busy, calm] = [await readyProject(), await readyProject()];
    const no = { summary: "No.", operations: [] };
    const { llm, calls } = model(...Array<object>(30).fill(no));
    // Together, so none can slip past the count.
    const results = await Promise.all(Array.from({ length: 23 }, () => ask(busy, llm)));
    expect(results.filter((r) => r.status === 422)).toHaveLength(20);
    expect(results.filter((r) => r.status === 429 && r.error === "rate_limited")).toHaveLength(3);
    expect(calls).toHaveLength(20);
    expect((await ask(calm, llm)).status).toBe(422);
    const buckets = await db.select().from(rateLimits);
    expect(buckets.find(({ bucket }) => bucket === `prompt:${busy.user.id}`)?.count).toBe(23);
  });

  it("asks once for a repeated request", async () => {
    const project = await readyProject();
    let finish = (_text: string) => {};
    const pending = new Promise<string>((resolve) => (finish = resolve));
    const { llm, calls } = model(() => pending);
    const body = { requestId: randomUUID(), expectedVersionId: project.first };
    const first = ask(project, llm, body);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    // The browser gave up and sent it again, while the first is still thinking.
    expect(await ask(project, llm, body)).toMatchObject({ status: 409, error: "already_requested" });
    finish(JSON.stringify(patchOf(setText("once"))));
    const saved = await first;
    expect(saved.status).toBe(200);
    // Once saved, a repeat gets the same answer, also after later edits.
    expect(await ask(project, llm, body)).toEqual(saved);
    await edit(project, patchOf(setText("later")));
    expect(await ask(project, llm, body)).toMatchObject({ status: 200, summary: "Test edit" });
    expect(calls).toHaveLength(1);
    expect(await runsOf(project)).toHaveLength(1);
  });
});

describe("answers that cannot be used", () => {
  it("repairs a broken answer once, and records both calls", async () => {
    const project = await readyProject();
    const broken = { summary: "x", operations: [{ ...setText("x"), startMs: 5 }] };
    const { llm, calls } = model(broken, patchOf(setText("fixed")));
    const saved = await ask(project, llm);
    expect(saved.status).toBe(200);
    expect(saved.current.edl.words[1]?.text).toBe("fixed");
    expect(calls).toHaveLength(2);
    expect(calls[1]!.system).toBe(calls[0]!.system);
    expect(calls[1]!.messages).toEqual([
      ...calls[0]!.messages,
      { role: "assistant", content: JSON.stringify(broken) },
      { role: "user", content: expect.stringMatching(/operations\.0: .*startMs/) as string },
    ]);
    expect(await runsOf(project)).toMatchObject([
      {
        status: "error", errorCode: "llm_bad_answer", schemaValidFirstPass: false, retryCount: 0,
        latencyMs: 100, inputTokens: 900, outputTokens: 40, reportedCostUsd: "0.000400",
      },
      {
        status: "success", errorCode: null, schemaValidFirstPass: true, retryCount: 1,
        latencyMs: 100, inputTokens: 900, outputTokens: 40, reportedCostUsd: "0.000400",
      },
    ]);
  });

  it.each<[string, Reply]>([
    ["no JSON", "Sure! Here you go"],
    ["a whole edit", { version: 1, words: [] }],
    ["an unknown operation", { summary: "x", operations: [{ op: "run_ffmpeg", args: "-i" }] }],
    ["26 operations", patchOf(...Array<EdlOperation>(26).fill(setText("x")))],
    ["a list", []],
  ])("gives up after one repair of %s", async (_name, reply) => {
    const project = await readyProject();
    const { llm, calls } = model(reply, reply, patchOf(setText("too late")));
    expect(await ask(project, llm)).toMatchObject({ status: 502, error: "llm_bad_answer" });
    expect(calls).toHaveLength(2);
    await expectUntouched(project);
    expect(await runsOf(project)).toMatchObject([
      { status: "error", errorCode: "llm_bad_answer", schemaValidFirstPass: false, retryCount: 0, inputTokens: 900 },
      { status: "error", errorCode: "llm_bad_answer", schemaValidFirstPass: false, retryCount: 1, inputTokens: 900 },
    ]);
  });

  it.each<[string, EdlOperation]>([
    ["unknown_word", { op: "toggle_words_deleted", wordIds: ["w_9999"], deleted: true }],
    ["unknown_segment", { op: "set_segment_deleted", segmentId: "seg_9", deleted: true }],
    ["unknown_overlay", { op: "remove_overlay", id: "overlay_1" }],
    ["unknown_sfx", { op: "remove_sfx", id: "sfx_1" }],
  ])("refuses the whole edit for an invented ID (%s), without a repair", async (code, operation) => {
    const project = await readyProject();
    const { llm, calls } = model(patchOf(setText("good"), operation));
    expect(await ask(project, llm)).toMatchObject({ status: 422, error: code });
    expect(calls).toHaveLength(1);
    await expectUntouched(project);
    expect(await runsOf(project)).toMatchObject([
      { status: "error", errorCode: code, schemaValidFirstPass: true, retryCount: 0, inputTokens: 900 },
    ]);
  });

  it("cannot write a scene itself, nor change pauses and the speaker's place", async () => {
    const project = await readyProject();
    const reply = { summary: "Done", operations: [{ op: "set_speaker_focus", focus: { x: 50, y: 40 } }] };
    const { llm, calls } = model(reply, { ...reply, operations: [{ op: "set_gap_protected", gapId: "gap_1_2", protected: true }] });
    expect(await ask(project, llm)).toMatchObject({ status: 502, error: "llm_bad_answer" });
    for (const op of ["set_gap_protected", "set_speaker_focus", "add_scene", "update_scene"]) {
      expect(calls[0]!.system).not.toContain(op);
    }
    await expectUntouched(project);
  });

  it("records what the user asked for, so a later proposal keeps it", async () => {
    const project = await readyProject();
    const operation: EdlOperation = { op: "set_word_lettering", wordIds: ["w_0002"], lettering: "script" };
    const saved = await ask(project, model(patchOf(operation)).llm);
    expect(saved.current.edl.words[1]).toMatchObject({ lettering: "script", userSet: ["lettering"] });
    const { llm, calls } = model({ summary: "No.", operations: [] });
    await ask(project, llm);
    expect(calls[0]!.messages[0]!.content).toMatch(/\["w_0002","[^"]+"(,"[a-z]+")*,"script"/);
  });

  it("passes on why the model cannot do it", async () => {
    const project = await readyProject();
    const { llm, calls } = model({ summary: "I cannot add music.", operations: [] });
    expect(await ask(project, llm)).toEqual({
      status: 422,
      error: "no_edit",
      summary: "I cannot add music.",
    });
    expect(calls).toHaveLength(1);
    await expectUntouched(project);
    expect(await runsOf(project)).toMatchObject([{ status: "error", errorCode: "no_edit" }]);
  });

  it.each([
    ["llm_timeout", 504],
    ["llm_cancelled", 499],
    ["llm_limited", 503],
    ["llm_rejected", 502],
    ["llm_truncated", 502],
  ] as const)("records a failed call (%s) with what it used", async (code, status) => {
    const project = await readyProject();
    const { llm, calls } = model("broken", new LlmError(code, 50, { usage: { ...NO_USAGE, outputTokens: 40, reportedCostUsd: 0.0004 } }));
    expect(await ask(project, llm)).toMatchObject({ status, error: code });
    expect(calls).toHaveLength(2);
    await expectUntouched(project);
    expect(await runsOf(project)).toMatchObject([
      { status: "error", errorCode: "llm_bad_answer", latencyMs: 100, inputTokens: 900, outputTokens: 40, retryCount: 0 },
      { status: "error", errorCode: code, schemaValidFirstPass: null, latencyMs: 50, inputTokens: null, outputTokens: 40, retryCount: 1 },
    ]);
  });

  it("does not save over an edit made while the model was thinking", async () => {
    const project = await readyProject();
    const { llm } = model(async () => {
      await edit(project, patchOf(setText("by hand")));
      return JSON.stringify(patchOf(setText("by model")));
    });
    expect(await ask(project, llm)).toMatchObject({ status: 409, error: "stale_version" });
    const versions = await versionsOf(project.id);
    expect(versions.map((v) => v.source).sort()).toEqual(["initial_auto", "manual_ui"]);
    expect(await runsOf(project)).toMatchObject([
      { status: "error", errorCode: "stale_version", inputTokens: 900 },
    ]);
  });

  it("logs only a code", async () => {
    const project = await readyProject();
    const { llm } = model("SECRET-ANSWER", "SECRET-ANSWER");
    await ask(project, llm, { prompt: "SECRET-PROMPT" });
    expect(warn.mock.calls).toEqual([["AI edit failed: llm_bad_answer"]]);
  });
});
