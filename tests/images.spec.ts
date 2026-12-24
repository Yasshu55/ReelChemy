/// <reference lib="dom" />
// Adds a picture in the editor and shows it in a scene, offline, with the real
// worker and FFmpeg.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { StorageOptions } from "./fixtures/browser.ts";
import { env, open, position, read } from "./fixtures/editor.ts";
import { idsOf, imageFile } from "./fixtures/invoices.ts";

test.describe.configure({ timeout: 90_000 });

const panel = (page: Page) => page.getByRole("region", { name: "Images", exact: true });

async function add(page: Page, file: string, description: string) {
  await panel(page).getByLabel("Picture", { exact: true }).setInputFiles(file);
  await panel(page).getByLabel("What does the picture show?").fill(description);
  await panel(page).getByRole("button", { name: "Add" }).click();
}
/** Adds a scene as the approval of a suggestion will. */
async function showInScene(page: Page, id: string, assetId: string) {
  const { current } = await read(page, id);
  const words = idsOf(0);
  const response = await page.request.post(`/api/projects/${id}/edl/manual`, {
    headers: { origin: env.APP_ORIGIN },
    data: {
      requestId: randomUUID(),
      expectedVersionId: current!.versionId,
      patch: {
        summary: "Show the invoice",
        operations: [{
          op: "add_scene",
          scene: {
            firstWordId: words[0], lastWordId: words.at(-1), purpose: "Show the paperwork", layout: "graphic",
            framing: { move: "hold", wordId: null }, heading: null, reveals: [], returnsTo: null,
            elements: [{ kind: "asset", version: 1, assetId, treatment: "card" }],
          },
        }],
      },
    },
  });
  expect(response.status(), await response.text()).toBe(200);
}

test("adds a picture, shows it and keeps it while it is used", async ({ page }) => {
  const storage: StorageOptions = { upload: imageFile, reads: [] };
  const { id, problems } = await open(page, storage, { clip: "invoices" });
  await add(page, imageFile, "My unpaid invoices");
  const item = panel(page).getByRole("listitem");
  await expect(item).toContainText("Ready", { timeout: 40_000 });
  await expect(item).toContainText("My unpaid invoices");
  await expect(item.locator("img")).toBeVisible();
  await expect(panel(page).getByLabel("What does the picture show?")).toHaveValue("");

  const [asset] = (await read(page, id)).assets;
  expect(asset).toMatchObject({ status: "ready", width: 900, height: 1200 });
  await showInScene(page, id, asset!.id);
  await page.reload();
  await position(page).fill("20");
  const picture = page.locator(".__remotion-player img");
  await expect(picture).toBeVisible();
  // It comes from memory, so a renewed link cannot make it flicker.
  expect(await picture.getAttribute("src")).toMatch(/^blob:/);
  expect(storage.reads!.filter((url) => url.includes("/picture.png"))).toHaveLength(2);

  await panel(page).getByRole("button", { name: "Remove My unpaid invoices" }).click();
  await expect(panel(page).getByRole("alert")).toContainText("Remove its scene first");
  await expect(item).toHaveCount(1);
  await page.getByRole("region", { name: "History" }).getByRole("button", { name: "Undo" }).click();
  await expect(page.locator(".__remotion-player img")).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Remove My unpaid invoices" }).click();
  await expect(item).toHaveCount(0);
  // The earlier version can still show it.
  await page.getByRole("region", { name: "History" }).getByRole("button", { name: "Redo" }).click();
  await expect(picture).toBeVisible();
  expect(problems).toEqual([]);
});

test("says what is wrong with a file, and names a picture that does not load", async ({ page }) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-images-"));
  try {
    const fake = path.join(folder, "fake.png");
    await writeFile(fake, "<svg onload='alert(1)'/>");
    const text = path.join(folder, "notes.txt");
    await writeFile(text, "notes");
    const storage: StorageOptions = { upload: fake };
    const { id, problems } = await open(page, storage, { clip: "invoices" });
    await panel(page).getByLabel("Picture", { exact: true }).setInputFiles(text);
    await expect(panel(page).getByRole("alert")).toContainText("PNG or JPEG");
    await expect(panel(page).getByRole("button", { name: "Add" })).toBeDisabled();

    await add(page, fake, "Not a picture");
    await expect(panel(page).getByRole("listitem")).toContainText("not a PNG or JPEG", { timeout: 40_000 });
    await expect(panel(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
    await panel(page).getByRole("button", { name: "Remove Not a picture" }).click();
    await expect(panel(page).getByRole("listitem")).toHaveCount(0);

    storage.upload = imageFile;
    await add(page, imageFile, "My unpaid invoices");
    await expect(panel(page).getByRole("listitem")).toContainText("Ready", { timeout: 40_000 });
    await showInScene(page, id, (await read(page, id)).assets[0]!.id);
    storage.refuse = ({ pathname }) => pathname.includes("/picture.");
    await page.reload();
    const alert = page.getByRole("region", { name: "Preview" }).getByRole("alert");
    await expect(alert).toContainText("Missing in this video: My unpaid invoices.");
    // The video still plays without it.
    await expect(position(page)).toBeVisible();
    delete storage.refuse;
    await alert.getByRole("button", { name: "Try again" }).click();
    await position(page).fill("20");
    await expect(page.locator(".__remotion-player img")).toBeVisible();
    await expect(alert).toHaveCount(0);
    expect(problems).toEqual([]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
