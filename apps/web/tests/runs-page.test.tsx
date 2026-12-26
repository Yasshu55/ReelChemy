// The page Costs and times, drawn on the server without a browser.
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, expect, it, vi } from "vitest";
import { createUploadProject } from "../src/db/projects.ts";
import { saveRun } from "../src/db/runs.ts";
import { users } from "../src/db/schema.ts";
import RunsPage from "../src/app/dashboard/runs/page.tsx";
import { createTestDb } from "./pglite.ts";

const state = vi.hoisted(() => ({ userId: null as string | null, db: null as unknown }));
vi.mock("@/lib/page-auth", () => ({ getPageUserId: async () => state.userId }));
vi.mock("@/db/client", () => ({ getDb: () => state.db }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({}),
}));

const { client, db } = await createTestDb();
state.db = db;
afterAll(() => client.close());

it("shows only the runs of the signed-in user", async () => {
  await expect(RunsPage()).rejects.toThrow("redirect /login?resume");
  const ids = [randomUUID(), randomUUID()];
  for (const [index, userId] of ids.entries()) {
    await db.insert(users).values({ id: userId, email: `${index}@page.test` });
    const { id: projectId } = await createUploadProject(db, { userId, title: `<b>Video ${index}</b>`, extension: "mp4", expectedBytes: 1 });
    await saveRun(db, { userId, projectId }, { mode: "full", model: "sonnet", pace: "gentle", format: "auto", style: "paper", footage: false, wish: null, tag: "same", referenceStyleId: null });
  }
  state.userId = ids[0]!;
  const html = renderToStaticMarkup(await RunsPage());
  expect(html).toContain("Tag: same");
  expect(html).toContain("&lt;b&gt;Video 0&lt;/b&gt;");
  expect(html).not.toContain("Video 1");
  expect(html).toContain("Cost by the price table");
  state.userId = randomUUID();
  expect(renderToStaticMarkup(await RunsPage())).toContain("No automatic edits yet.");
});
