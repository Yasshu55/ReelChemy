/// <reference lib="dom" />
// Compares the preview with the downloaded MP4. Runs offline with the real
// worker. The last measurements are in parity-report.md.
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { buildSchedule } from "../packages/edl/src/index.ts";
import { expectSeek, open, position } from "./fixtures/editor.ts";
import { operations as invoiceEdit } from "./fixtures/invoice-edit.ts";
import { exportAndCompare, exportAndCompareScenes, note, operations } from "./fixtures/parity.ts";
import { makeBundle } from "./fixtures/render-browser.ts";

let folder = "";
test.beforeAll(async () => {
  test.setTimeout(120_000);
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-parity-"));
  await makeBundle();
});
test.afterAll(() => rm(folder, { recursive: true, force: true }));

test("the download shows and sounds like the preview", async ({ page }) => {
  test.setTimeout(300_000);
  const { edl, problems } = await open(page, {}, { operations });
  await exportAndCompare(page, edl, folder);
  expect(problems).toEqual([]);
});

test("scenes and lettering look the same in the download", async ({ page }) => {
  test.setTimeout(300_000);
  const { edl, problems } = await open(page, {}, { clip: "invoices", operations: invoiceEdit });
  await exportAndCompareScenes(page, edl, folder);
  expect(problems).toEqual([]);
});

test("seeks to each cut on a slow network", async ({ page }) => {
  test.setTimeout(120_000);
  const { edl, problems } = await open(page, { latencyMs: 700 });
  await expect(position(page)).toBeVisible();
  const { ranges } = buildSchedule(edl.keepSegments);
  const seeks = [];
  // Backwards first, so no part has been loaded by the one before it.
  for (const { outputStartFrame: frame } of ranges.toReversed()) {
    const started = Date.now();
    await expectSeek(page, edl, frame);
    seeks.push({ frame, ms: Date.now() - started });
  }
  note("cold seeks", { latencyMs: 700, seeks });
  expect(problems).toEqual([]);
});
