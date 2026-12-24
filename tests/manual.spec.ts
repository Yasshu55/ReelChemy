/// <reference lib="dom" />
// Edits a project by hand in the real editor. Runs offline and for free.
import { expect, type Locator, type Page, test } from "@playwright/test";
import { buildSchedule, type EdlV1 } from "../packages/edl/src/index.ts";
import { expectPicture, expectSeek, frameOf, liveSounds, open, read } from "./fixtures/editor.ts";

test.describe.configure({ timeout: 120_000 });

const transcript = (page: Page) => page.getByRole("region", { name: "Transcript" });
const history = (page: Page) => page.getByRole("region", { name: "History" });
const wordIn = (page: Page, text: string) =>
  transcript(page).getByRole("button", { name: text, exact: true });
const tools = (page: Page) => page.getByRole("group", { name: "Selected words" });


test("changes everything by hand, and history brings it back", async ({ page }) => {
  const { id, edl: original, problems } = await open(page);
  let version = 1;
  const saved: EdlV1[] = [original];
  /** Does one thing and returns the edit that the server saved for it. */
  const step = async (action: () => Promise<unknown>): Promise<EdlV1> => {
    await action();
    version += 1;
    await expect(history(page).getByRole("status")).toHaveText(`Version ${version} saved`);
    const { current } = await read(page, id);
    expect(current?.versionNumber).toBe(version);
    saved.push(current!.edl);
    return current!.edl;
  };
  await expectSeek(page, original, 0);
  const frames = (edl: EdlV1) => buildSchedule(edl.keepSegments).durationInFrames;
  const caption = page.locator(".__remotion-player");

  // Text. Clicking the word also goes to it.
  await wordIn(page, "word5").click();
  await expect.poll(() => frameOf(page)).toBeGreaterThan(30);
  await tools(page).getByLabel("Word text").fill("नमस्ते");
  let edl = await step(() => tools(page).getByRole("button", { name: "Save text" }).click());
  expect(edl.words[4]?.text).toBe("नमस्ते");
  await expect(caption.getByText("नमस्ते")).toBeVisible();

  // Filler
  await expect(wordIn(page, "um (removed)")).toBeVisible();
  edl = await step(() => page.getByRole("button", { name: "Restore filler words" }).click());
  expect(edl.words[3]?.deleted).toBe(false);
  expect(frames(edl)).toBeGreaterThan(frames(original));

  // Two words at once, and the picture under the playhead stays.
  await expectSeek(page, edl, 200);
  await wordIn(page, "word1").click();
  await wordIn(page, "word2").click({ modifiers: ["Shift"] });
  await expect(tools(page)).toContainText("2 words selected");
  await expectSeek(page, edl, 200);
  const beforeCut = edl;
  edl = await step(() => tools(page).getByRole("button", { name: "Remove words" }).click());
  expect(edl.words.slice(0, 3).map((w) => w.deleted)).toEqual([true, true, false]);
  const removed = frames(beforeCut) - frames(edl);
  expect(removed).toBeGreaterThan(20);
  await expect.poll(() => frameOf(page)).toBe(200 - removed);
  await expectPicture(page, edl, 200 - removed);
  // The soundtrack was replaced, not added.
  expect(await liveSounds(page)).toBe(1);

  // Emphasis
  await wordIn(page, "word6").click();
  edl = await step(() => tools(page).getByLabel("Emphasis").selectOption("hook"));
  expect(edl.words[5]?.emphasis).toBe("hook");
  edl = await step(() => tools(page).getByRole("button", { name: "Handwriting" }).click());
  expect(edl.words[5]).toMatchObject({ lettering: "script", userSet: ["emphasis", "lettering"] });
  await expect(tools(page).getByRole("button", { name: "Handwriting" })).toHaveAttribute("aria-pressed", "true");
  edl = await step(() => tools(page).getByRole("button", { name: "Clear" }).click());
  expect(edl.words[5]).toMatchObject({ emphasis: "none", lettering: "sans" });

  // A whole part, and back
  const parts = transcript(page).getByRole("listitem");
  const last = await parts.count();
  edl = await step(() => page.getByRole("button", { name: `Remove part ${last}` }).click());
  expect(edl.manualCuts).toHaveLength(1);
  await expect(parts).toHaveCount(last);
  edl = await step(() => page.getByRole("button", { name: `Restore part ${last}` }).click());
  expect(edl.manualCuts).toEqual([]);
  edl = await step(() => page.getByRole("button", { name: `Remove part ${last}` }).click());

  // Style
  edl = await step(() => page.getByText("Highlight box").click());
  edl = await step(() => page.getByLabel("Text color").fill("#aabbcc"));
  edl = await step(() => page.getByLabel("Highlight color").fill("#00ff88"));
  edl = await step(() => page.getByLabel("Capital letters").check());
  // Holding a key makes many values and one version.
  edl = await step(async () => {
    await page.getByLabel("Size").focus();
    for (let i = 0; i < 6; i += 1) await page.keyboard.press("ArrowRight");
  });
  expect(edl.captionStyle).toEqual({
    ...original.captionStyle,
    preset: "highlight-box",
    textColor: "#AABBCC",
    highlightColor: "#00FF88",
    uppercase: true,
    fontSize: original.captionStyle.fontSize + 6,
  });
  await expectSeek(page, edl, 30);
  const colors = () =>
    caption.evaluate((root) =>
      [...root.querySelectorAll("span")].map((span) => getComputedStyle(span).backgroundColor),
    );
  await expect.poll(colors).toContain("rgb(0, 255, 136)");

  // Pauses
  const before = frames(edl);
  edl = await step(() => page.getByLabel("Cut pauses longer than").fill("1300"));
  expect(edl.silenceThresholdMs).toBe(1_300);
  expect(frames(edl)).toBeGreaterThan(before); // the 1.1 s pause is back
  expect(edl.manualCuts).toHaveLength(1);
  expect(edl.words[4]?.text).toBe("नमस्ते");
  await page.screenshot({ path: test.info().outputPath("studio.png"), fullPage: true });

  // Everything survives a reload.
  await page.reload();
  await expect(history(page).getByRole("status")).toHaveText(`Version ${version} saved`);
  expect((await read(page, id)).current?.edl).toEqual(edl);
  await expect(wordIn(page, "नमस्ते")).toBeVisible();
  await expect(page.getByLabel("Text color")).toHaveValue("#aabbcc");
  await expect(page.getByRole("radio", { name: "Highlight box" })).toBeChecked();
  await expectSeek(page, edl, 30);

  // Undo to the start, then redo to the end. Each step is exactly what it was.
  const undo = history(page).getByRole("button", { name: "Undo" });
  const redo = history(page).getByRole("button", { name: "Redo" });
  await expect(redo).toBeDisabled();
  const goTo = async (button: Locator, at: number) => {
    await button.click();
    await expect(history(page).getByRole("status")).toHaveText(`Version ${at} saved`);
    expect((await read(page, id)).current?.edl).toEqual(saved[at - 1]);
  };
  for (let at = version - 1; at >= 1; at -= 1) await goTo(undo, at);
  await expect(undo).toBeDisabled();
  await expect(wordIn(page, "word5")).toBeVisible();
  await expectSeek(page, original, 100);
  for (let at = 2; at <= version; at += 1) await goTo(redo, at);
  await expect(redo).toBeDisabled();

  // The keyboard does the same, but not while typing.
  await page.keyboard.press("Control+z");
  await expect(history(page).getByRole("status")).toHaveText(`Version ${version - 1} saved`);
  await wordIn(page, "word6").click();
  await tools(page).getByLabel("Word text").fill("typing");
  await page.keyboard.press("Control+z");
  await expect(tools(page).getByLabel("Word text")).toHaveValue("word6");
  await expect(history(page).getByRole("status")).toHaveText(`Version ${version - 1} saved`);

  expect(await liveSounds(page)).toBe(1);
  expect((await read(page, id)).versions).toHaveLength(version);
  expect(problems).toEqual([]);
});

test("settles a conflict between two tabs on one saved edit", async ({ page }) => {
  const { id } = await open(page);
  const other = await page.context().newPage();
  await other.goto(`/editor/${id}`);
  await wordIn(page, "word5").click();
  await wordIn(other, "word6").click();

  await tools(other).getByLabel("Word text").fill("winner");
  await tools(other).getByRole("button", { name: "Save text" }).click();
  await expect(history(other).getByRole("status")).toHaveText("Version 2 saved");

  await tools(page).getByLabel("Word text").fill("loser");
  await tools(page).getByRole("button", { name: "Save text" }).click();
  await expect(history(page).getByRole("alert")).toContainText("changed somewhere else");
  // Both tabs now show the same edit, without the lost change.
  for (const tab of [page, other]) {
    await expect(history(tab).getByRole("status")).toHaveText("Version 2 saved");
    await expect(wordIn(tab, "winner")).toBeVisible();
    await expect(wordIn(tab, "word5")).toBeVisible();
    await expect(wordIn(tab, "loser")).toBeHidden();
  }
  // Trying again works.
  await tools(page).getByLabel("Word text").fill("both");
  await tools(page).getByRole("button", { name: "Save text" }).click();
  await expect(history(page).getByRole("status")).toHaveText("Version 3 saved");
  await expect(history(page).getByRole("alert")).toBeHidden();
  const { current, versions } = await read(page, id);
  expect(current?.edl.words.slice(4, 6).map((w) => w.text)).toEqual(["both", "winner"]);
  expect(versions).toHaveLength(3);
});

test("shows a choice at once, and keeps the last one made while saving", async ({ page }) => {
  const { id, edl } = await open(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/edl/manual", async (route) => {
    await held;
    await route.continue();
  });
  const capitals = page.getByLabel("Capital letters");
  await capitals.check();
  await capitals.uncheck();
  await page.getByText("Minimal clean").click();
  await expect(page.getByRole("radio", { name: "Minimal clean" })).toBeChecked();
  await expect(history(page).getByRole("status")).toHaveText("Saving…");
  release();
  await expect(history(page).getByRole("status")).toHaveText("Version 4 saved");
  await expect(capitals).not.toBeChecked();
  expect((await read(page, id)).current?.edl.captionStyle).toEqual({
    ...edl.captionStyle,
    preset: "minimal-clean",
  });
});

test("saves once when the answer gets lost", async ({ page }) => {
  const { id } = await open(page);
  let lost = 0;
  await page.route("**/edl/manual", async (route) => {
    if (lost++ > 0) return route.continue();
    await route.fetch(); // The server saves it, but the browser never hears.
    return route.abort();
  });
  await page.getByText("Minimal clean").click();
  await expect(history(page).getByRole("status")).toHaveText("Version 2 saved");
  expect(lost).toBe(2);
  expect((await read(page, id)).versions).toHaveLength(2);
  await expect(history(page).getByRole("alert")).toBeHidden();
});

test("warns before a cut at an estimated time, and refuses to cut everything", async ({ page }) => {
  const { id } = await open(page, {}, { estimatedWordId: "w_0002" });
  await wordIn(page, "word2").click();
  await tools(page).getByRole("button", { name: "Remove words" }).click();
  await expect(tools(page).getByRole("alert")).toContainText("estimated");
  await tools(page).getByRole("button", { name: "Cancel" }).click();
  expect((await read(page, id)).versions).toHaveLength(1);
  await tools(page).getByRole("button", { name: "Remove words" }).click();
  await tools(page).getByRole("button", { name: "Remove anyway" }).click();
  await expect(history(page).getByRole("status")).toHaveText("Version 2 saved");

  // Cut part after part. The last one is refused.
  const remove = transcript(page).getByRole("button", { name: /^Remove part/ });
  let version = 2;
  while ((await remove.count()) > 1) {
    await remove.first().click();
    version += 1;
    await expect(history(page).getByRole("status")).toHaveText(`Version ${version} saved`);
  }
  await remove.first().click();
  await expect(history(page).getByRole("alert")).toContainText("remove the whole video");
  expect((await read(page, id)).versions).toHaveLength(version);
});
