// The version store on an in-process Postgres. No network is used.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { fakeEnv } from "./fixtures.ts";
import { describeHistory, historyTools, patchOf, setText } from "./history.ts";
import { createTestDb } from "./pglite.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
afterAll(() => client.close());
afterEach(() => vi.restoreAllMocks());

describeHistory(env, db);

const { readyProject, edit, move, post, versionsOf, row } = historyTools(env, db);

it("rejects a bad edit as a whole and logs what it named", async () => {
  const project = await readyProject();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const unknown = { op: "remove_overlay", id: "overlay_nope\nforged line" } as const;
  expect(await edit(project, patchOf(setText("ok"), unknown))).toMatchObject({
    status: 422,
    error: "unknown_overlay",
  });
  expect(warn.mock.calls).toEqual([
    ['edit rejected: unknown_overlay at 1, "overlay_nope\\nforged line"'],
  ]);
  const { keepSegments } = (await versionsOf(project.id))[0]!.edlJson;
  const erase = keepSegments.map(({ id: segmentId }) => ({
    op: "set_segment_deleted" as const,
    segmentId,
    deleted: true,
  }));
  expect(await edit(project, patchOf(...erase))).toMatchObject({
    status: 422,
    error: "zero_frames",
  });
  expect(await versionsOf(project.id)).toHaveLength(1);
});

it("rejects malformed requests", async () => {
  const project = await readyProject();
  const good = { requestId: randomUUID(), expectedVersionId: project.first };
  for (const body of [
    good,
    { ...good, patch: patchOf() },
    { ...good, patch: { operations: [setText("x")] } },
    { ...good, patch: patchOf({ ...setText("x"), startMs: 5 } as never) },
    { ...good, patch: patchOf(setText("x")), edl: {} },
    { ...good, requestId: "1", patch: patchOf(setText("x")) },
  ]) {
    expect(await post(project, "manual", body)).toMatchObject({ status: 400, error: "invalid_request" });
  }
  expect(await post(project, "undo", { ...good, steps: 2 })).toMatchObject({ status: 400 });
  expect(await versionsOf(project.id)).toHaveLength(1);
});

it("remembers only the last 50 undo and redo requests", async () => {
  const project = await readyProject();
  await edit(project, patchOf(setText("x")));
  const requests: string[] = [];
  for (let i = 0; i < 55; i += 1) {
    const requestId = randomUUID();
    requests.push(requestId);
    expect((await move(project, i % 2 ? "redo" : "undo", { requestId })).status).toBe(200);
  }
  expect((await row(project.id)).historyRequestIds).toEqual(requests.slice(-50));
});
