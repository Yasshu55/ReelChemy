/// <reference lib="dom" />
// Edits a project by typing requests, with a stand-in for the AI and for
// Langfuse. Runs offline and for free.
import { expect, type Page, test } from "@playwright/test";
import { eq } from "../apps/web/tests/drizzle.ts";
import { pipelineRuns } from "../apps/web/src/db/schema.ts";
import { buildSchedule } from "../packages/edl/src/index.ts";
import { db, expectPicture, expectSeek, open, read } from "./fixtures/editor.ts";
import { STAND_IN } from "./fixtures/offline-fetch.ts";

test.describe.configure({ timeout: 120_000 });

interface Span {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: { key: string; value: Record<string, unknown> }[];
  status: { code: number; message?: string };
}
interface Control {
  asked: { messages: { role: string; content: string }[] }[];
  traces: {
    headers: Record<string, string>;
    body: { resourceSpans: { scopeSpans: { spans: Span[] }[] }[] };
  }[];
}
/** Sets what the AI answers next, and forgets everything before. */
const prepare = (
  replies: (object | string)[],
  more: { delayMs?: number; langfuse?: "ok" | "down" | "silent" } = {},
) =>
  fetch(`${STAND_IN}/control`, {
    method: "PUT",
    body: JSON.stringify({
      replies: replies.map((r) => (typeof r === "string" ? r : JSON.stringify(r))),
      ...more,
    }),
  });
const received = async () => (await (await fetch(`${STAND_IN}/control`)).json()) as Control;
/** Traces are sent after the response, so wait for them. */
async function traces(count: number) {
  await expect.poll(async () => (await received()).traces.length).toBe(count);
  return (await received()).traces;
}
const valuesOf = (span: Span) =>
  Object.fromEntries(span.attributes.map(({ key, value }) => [key, Object.values(value)[0]]));

const chat = (page: Page) => page.getByRole("region", { name: "AI edits" });
const box = (page: Page) => chat(page).getByLabel("What should change?");
const log = (page: Page) => chat(page).getByRole("log");
const status = (page: Page) =>
  page.getByRole("region", { name: "History" }).getByRole("status");
async function ask(page: Page, prompt: string) {
  await box(page).fill(prompt);
  await chat(page).getByRole("button", { name: "Send" }).click();
}

test("saves what was asked, shows it, and takes it back", async ({ page }) => {
  // It could try to look like a part of the page.
  const summary = "Cut the start. <b>Bold</b> [link](https://evil.example)";
  await prepare(
    [
      {
        summary,
        operations: [
          { op: "toggle_words_deleted", wordIds: ["w_0001", "w_0002"], deleted: true },
          { op: "update_word_text", wordId: "w_0005", text: "हैलो" },
        ],
      },
    ],
    { delayMs: 1_500 },
  );
  const { id, edl: original, problems } = await open(page);
  await expectSeek(page, original, 0);

  await box(page).fill("Cut the first two words");
  await box(page).press("Enter");
  await expect(status(page)).toHaveText("AI is editing…");
  await expect(log(page)).toContainText("Working on it…");
  await expect(chat(page).getByRole("button", { name: "Send" })).toBeDisabled();

  // The dev server compiles this route on its first use, which takes seconds.
  await expect(status(page)).toHaveText("Version 2 saved", { timeout: 30_000 });
  await expect(log(page).getByText(summary, { exact: true })).toBeVisible();
  await expect(log(page).locator("b, a")).toHaveCount(0);
  await expect(box(page)).toHaveValue("");

  // The preview plays exactly what the server saved.
  const { current, versions } = await read(page, id);
  const edl = current!.edl;
  expect(current?.versionNumber).toBe(2);
  expect(versions.find((v) => v.versionNumber === 2)?.source).toBe("ai_prompt");
  expect(edl.words.slice(0, 2).map((w) => w.deleted)).toEqual([true, true]);
  const { durationInFrames } = buildSchedule(edl.keepSegments);
  expect(durationInFrames).toBeLessThan(buildSchedule(original.keepSegments).durationInFrames);
  for (const frame of [0, 60, durationInFrames - 1]) await expectSeek(page, edl, frame);
  const word = edl.words[4]!;
  await page
    .getByRole("region", { name: "Transcript" })
    .getByRole("button", { name: word.text, exact: true })
    .click();
  await expect(page.locator(".__remotion-player").getByText("हैलो")).toBeVisible();

  // The AI saw the request and the edit, and no address.
  const { asked } = await received();
  expect(asked).toHaveLength(1);
  const sent = JSON.stringify(asked);
  expect(sent).toContain("Cut the first two words");
  expect(sent).not.toMatch(/r2\.cloudflarestorage|X-Amz/);

  const undo = log(page).getByRole("button", { name: "Undo this edit" });
  await undo.click();
  await expect(status(page)).toHaveText("Version 1 saved");
  await expect(undo).toBeHidden();
  expect((await read(page, id)).current?.edl).toEqual(original);
  await expectSeek(page, original, 0);

  // It also comes back, and survives a reload.
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(status(page)).toHaveText("Version 2 saved");
  await page.reload();
  await expect(status(page)).toHaveText("Version 2 saved");
  await expectPicture(page, edl, 0);
  expect(problems).toEqual([]);
});

test("keeps the video when the AI cannot do it", async ({ page }) => {
  await prepare([
    { summary: "I cannot add music.", operations: [] },
    { summary: "x", operations: [{ op: "remove_overlay", id: "overlay_99" }] },
  ]);
  const { id, edl, versionId } = await open(page);
  await expect(chat(page).getByRole("button", { name: "Send" })).toBeDisabled();
  await ask(page, "Add music");
  await expect(log(page)).toContainText("I cannot add music.");
  // The text stays, to be changed and sent again.
  await expect(box(page)).toHaveValue("Add music");
  await ask(page, "Remove the title");
  await expect(log(page)).toContainText("The AI could not do that. The video was not changed.");
  // The AI service is down.
  await ask(page, "Try again");
  await expect(log(page).getByText("The AI could not do that.")).toHaveCount(2);
  await expect(log(page).getByRole("button")).toHaveCount(0);
  await expect(status(page)).toHaveText("Version 1 saved");
  expect((await read(page, id)).current).toMatchObject({ versionId, edl });

  await box(page).fill("x".repeat(600));
  await expect(chat(page)).toContainText("500/500");
});

test("finds an edit whose answer was lost", async ({ page }) => {
  await prepare(
    [{ summary: "Bigger", operations: [{ op: "update_caption_style", patch: { fontSize: 90 } }] }],
    { delayMs: 3_000 },
  );
  const { id } = await open(page);
  let lost = 0;
  await page.route("**/edl/prompt", async (route) => {
    if (lost > 0) return route.continue();
    lost += 1;
    // The server gets it and goes on, but the browser hears nothing.
    void route.fetch().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.abort("connectionreset");
  });
  await ask(page, "Make the captions bigger");
  await expect(log(page).getByText("Bigger", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(status(page)).toHaveText("Version 2 saved");
  expect((await read(page, id)).current?.edl.captionStyle.fontSize).toBe(90);
  expect((await received()).asked).toHaveLength(1);
});

test("traces totals and codes, and nothing private", async ({ page }) => {
  const prompt = "PRIVATE-REQUEST make it blue";
  const broken = "PRIVATE-ANSWER, not JSON https://private.example/x";
  await prepare([
    broken,
    {
      summary: "PRIVATE-SUMMARY",
      operations: [{ op: "update_caption_style", patch: { highlightColor: "#0000FF" } }],
    },
  ]);
  const { id, userId } = await open(page);
  await ask(page, prompt);
  await expect(log(page)).toContainText("PRIVATE-SUMMARY");
  const [trace] = await traces(1);
  expect(trace!.headers).toMatchObject({
    authorization: "Bearer offline-langfuse-key",
    "langfuse-project-id": "offline-project",
  });

  const spans = trace!.body.resourceSpans[0]!.scopeSpans[0]!.spans;
  expect(spans.map(({ name, status }) => [name, status])).toEqual([
    ["ai_patch", { code: 1 }],
    ["ask", { code: 2, message: "llm_bad_answer" }],
    ["repair", { code: 1 }],
  ]);
  const [root, first] = spans as [Span, Span, Span];
  expect(spans.map((s) => s.parentSpanId)).toEqual([undefined, root.spanId, root.spanId]);
  expect(valuesOf(root)).toMatchObject({
    "langfuse.session.id": id,
    "langfuse.observation.metadata.result": "saved",
    "langfuse.observation.metadata.repairs": 1,
    "langfuse.observation.metadata.schema_valid_first_pass": false,
    "langfuse.observation.metadata.input_tokens": 1_800,
    "langfuse.observation.metadata.output_tokens": 80,
  });
  expect(valuesOf(first)).toMatchObject({
    "langfuse.observation.model.name": "offline-model",
    "langfuse.observation.usage_details": '{"input":900,"output":40}',
  });

  const text = JSON.stringify(trace!.body);
  for (const secret of ["PRIVATE", "://", "offline-langfuse-key", "offline-openai", "word1", "0000FF", userId]) {
    expect(text).not.toContain(secret);
  }
  // The same totals as in the database, under the same ID.
  // A row for each call. The first has the ID of the trace.
  const runs = (await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, id))).sort((a, b) => a.retryCount - b.retryCount);
  const call = { stage: "ai_patch", step: "chat", inputTokens: 900, outputTokens: 40 };
  expect(runs).toMatchObject([{ ...call, retryCount: 0, status: "error" }, { ...call, retryCount: 1, status: "success" }]);
  expect(runs[0]!.attemptId.replaceAll("-", "")).toBe(root.traceId);
});

test("edits as usual while Langfuse is down or silent", async ({ page }) => {
  const { id } = await open(page);
  let version = 1;
  for (const langfuse of ["down", "silent"] as const) {
    version += 1;
    const fontSize = 60 + version;
    await prepare(
      [{ summary: `Size ${fontSize}`, operations: [{ op: "update_caption_style", patch: { fontSize } }] }],
      { langfuse },
    );
    await ask(page, "Change the size");
    // Sooner than the five seconds after which sending gives up.
    await expect(log(page)).toContainText(`Size ${fontSize}`, { timeout: 4_000 });
    await expect(status(page)).toHaveText(`Version ${version} saved`);
    expect((await read(page, id)).current?.edl.captionStyle.fontSize).toBe(fontSize);
    await traces(1);
  }
});
