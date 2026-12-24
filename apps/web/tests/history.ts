import { randomUUID } from "node:crypto";
import {
  applyPatch,
  type EdlOperation,
  type EdlPatchResponse,
  mapSourceMsToOutputFrame,
  buildSchedule,
} from "@reelchemy/edl";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client.ts";
import type { EditState } from "../src/db/versions.ts";
import { projects } from "../src/db/schema.ts";
import { moveHistory, saveManualEdit } from "../src/lib/edits.ts";
import type { WebEnv } from "../src/lib/env.ts";
import { respond } from "../src/lib/http.ts";
import { ingestTools, success } from "./ingest.ts";

type Tools = ReturnType<typeof ingestTools>;
type Project = Awaited<ReturnType<Tools["newProject"]>>;
type Direction = "undo" | "redo";

export const setText = (text: string): EdlOperation => ({
  op: "update_word_text",
  wordId: "w_0002",
  text,
});
export const patchOf = (...operations: EdlOperation[]): EdlPatchResponse => ({
  summary: "Test edit",
  operations,
});

/** Helpers that act as the editor in the browser. */
export function historyTools(env: WebEnv, db: Db) {
  const tools = ingestTools(env, db);

  /** A project whose version 1 was made by a finished ingest. */
  async function readyProject() {
    const project = await tools.newProject();
    const job = await tools.startJob(project);
    expect(await tools.report(success(job))).toMatchObject({ outcome: "recorded" });
    return { ...project, first: await head(project.id) };
  }
  const head = async (id: string) =>
    (await tools.row(id)).currentEdlVersionId ?? "";

  async function post(
    { id, user }: Project,
    action: "manual" | Direction,
    body: unknown,
    origin = env.APP_ORIGIN,
  ) {
    const request = new Request(`${env.APP_ORIGIN}/api/projects/${id}/edl/${action}`, {
      method: "POST",
      headers: { origin, cookie: user.cookie },
      body: JSON.stringify(body),
    });
    const context = { env, db };
    const response = await respond(() =>
      action === "manual"
        ? saveManualEdit(request, id, context)
        : moveHistory(request, id, action, context),
    );
    const answer = (await response.json()) as EditState & { error?: string };
    return { status: response.status, ...answer };
  }

  /** Changes the project from its current version, or from a given one. */
  async function edit(
    project: Project,
    patch: unknown,
    { requestId = randomUUID() as string, from = "" } = {},
  ) {
    const expectedVersionId = from || (await head(project.id));
    return post(project, "manual", { requestId, expectedVersionId, patch });
  }
  async function move(
    project: Project,
    direction: Direction,
    { requestId = randomUUID() as string, from = "" } = {},
  ) {
    const expectedVersionId = from || (await head(project.id));
    return post(project, direction, { requestId, expectedVersionId });
  }
  return { ...tools, readyProject, head, post, edit, move };
}

const textOf = (state: EditState) => state.current.edl.words[1]?.text;

/** Checks against a migrated database. They delete their own rows. */
export function describeHistory(env: WebEnv, db: Db) {
  const tools = historyTools(env, db);
  const { readyProject, newUser, head, post, edit, move, row, versionsOf, show } = tools;

  describe("history", { timeout: 30_000 }, () => {
    afterAll(tools.cleanUp, 30_000);

    it("saves an edit as a new version and keeps the old one", async () => {
      const project = await readyProject();
      const [before] = await versionsOf(project.id);
      const patch = patchOf(setText("Hello"), {
        op: "toggle_words_deleted",
        wordIds: ["w_0001"],
        deleted: false,
      });
      const requestId = randomUUID();
      const saved = await edit(project, patch, { requestId });
      expect(saved).toMatchObject({ status: 200, canUndo: true, canRedo: false });

      const analysis = success({ projectId: "", jobId: "", stt: { provider: "deepgram" } } as never).analysis;
      const expected = applyPatch(before!.edlJson, patch, analysis, requestId, { requestedBy: "user" });
      expect(expected.ok && expected.edl).toEqual(saved.current.edl);
      // The restored word is really back in the video.
      const { keepSegments } = saved.current.edl;
      expect(mapSourceMsToOutputFrame(buildSchedule(keepSegments), 200)).not.toBeNull();

      const versions = (await versionsOf(project.id)).sort((a, b) => a.versionNumber - b.versionNumber);
      expect(versions).toHaveLength(2);
      expect(versions[0]).toEqual(before);
      expect(versions[1]).toMatchObject({
        id: saved.current.versionId,
        versionNumber: 2,
        parentVersionId: project.first,
        requestId,
        source: "manual_ui",
        patchJson: patch,
        edlJson: saved.current.edl,
        promptText: null,
        modelUsed: null,
      });
      const { body } = await show(project);
      expect(body).toMatchObject({ current: saved.current, canUndo: true, canRedo: false });
      expect(body.versions.map((v) => v.summary)).toEqual([null, "Test edit"]);
    });

    it("lets one of several edits from the same version win", async () => {
      const project = await readyProject();
      const results = await Promise.all(
        ["a", "b", "c", "d"].map((text) =>
          edit(project, patchOf(setText(text)), { from: project.first }),
        ),
      );
      const saved = results.filter((r) => r.status === 200);
      expect(saved).toHaveLength(1);
      expect(results.filter((r) => r.status === 409).map((r) => r.error)).toEqual(
        Array(3).fill("stale_version"),
      );
      expect(await versionsOf(project.id)).toHaveLength(2);
      expect(await head(project.id)).toBe(saved[0]?.current.versionId);
      // Undo and redo from an old version change nothing either.
      for (const direction of ["undo", "redo"] as const) {
        expect(await move(project, direction, { from: project.first })).toMatchObject({
          status: 409,
          error: "stale_version",
        });
      }
      expect(await head(project.id)).toBe(saved[0]?.current.versionId);
    });

    it("handles a repeated request once", async () => {
      const project = await readyProject();
      const requestId = randomUUID();
      const send = () =>
        edit(project, patchOf(setText("once")), { requestId, from: project.first });
      const results = await Promise.all([send(), send(), send()]);
      results.push(await send());
      const { status, ...first } = results[0]!;
      for (const result of results) expect(result).toEqual({ status: 200, ...first });
      expect(await versionsOf(project.id)).toHaveLength(2);

      // A repeated undo moves one step, not two.
      await edit(project, patchOf(setText("twice")));
      const from = await head(project.id);
      const undo = randomUUID();
      const undos = await Promise.all([1, 2, 3].map(() => move(project, "undo", { requestId: undo, from })));
      expect(undos.map((r) => [r.status, textOf(r)])).toEqual(Array(3).fill([200, "once"]));
      // Even after a redo has brought the same version back.
      expect(textOf(await move(project, "redo"))).toBe("twice");
      expect(textOf(await move(project, "undo", { requestId: undo, from }))).toBe("twice");
      expect(await head(project.id)).toBe(from);
      // A late repeat of an edit does not end the undo.
      await move(project, "undo");
      expect(await send()).toMatchObject({ status: 200, canRedo: true });
      expect(await versionsOf(project.id)).toHaveLength(3);
    });

    it("undoes and redoes several steps to the exact edits", async () => {
      const project = await readyProject();
      const states = [(await show(project)).body.current!];
      for (const text of ["one", "two", "three"]) {
        states.push((await edit(project, patchOf(setText(text)))).current);
      }
      for (const at of [2, 1, 0]) {
        const state = await move(project, "undo");
        expect(state).toMatchObject({ status: 200, canUndo: at > 0, canRedo: true });
        expect(state.current).toEqual(states[at]);
      }
      expect(await move(project, "undo")).toMatchObject({ status: 409, error: "nothing_to_change" });
      for (const at of [1, 2, 3]) {
        const state = await move(project, "redo");
        expect(state).toMatchObject({ status: 200, canUndo: true, canRedo: at < 3 });
        expect(state.current).toEqual(states[at]);
      }
      expect(await move(project, "redo")).toMatchObject({ status: 409, error: "nothing_to_change" });
      // Moving made no versions.
      expect(await versionsOf(project.id)).toHaveLength(4);
    });

    it("drops redo after a new edit, and undo follows the new branch", async () => {
      const project = await readyProject();
      await edit(project, patchOf(setText("A")));
      const a = await head(project.id);
      await edit(project, patchOf(setText("B")));
      await move(project, "undo");
      const saved = await edit(project, patchOf(setText("C")));
      expect(saved).toMatchObject({ canRedo: false, current: { versionNumber: 4 } });
      expect((await row(project.id)).redoIds).toEqual([]);
      expect(await move(project, "redo")).toMatchObject({ status: 409 });
      // Back to A, its parent, and not to B, the version before it by number.
      const undone = await move(project, "undo");
      expect([undone.current.versionId, textOf(undone)]).toEqual([a, "A"]);
      expect(textOf(await move(project, "redo"))).toBe("C");
      expect(await versionsOf(project.id)).toHaveLength(4);
    });

    it("lets only the owner change a project", async () => {
      const project = await readyProject();
      const other = await readyProject();
      const stranger = { ...project, user: await newUser() };
      const nobody = { ...project, user: { id: randomUUID(), cookie: "" } };
      const change = () => ({ requestId: randomUUID(), expectedVersionId: project.first });
      const patch = patchOf(setText("mine"));
      for (const action of ["manual", "undo", "redo"] as const) {
        const body = () => (action === "manual" ? { ...change(), patch } : change());
        expect(await post(stranger, action, body())).toMatchObject({ status: 404 });
        expect(await post(nobody, action, body())).toMatchObject({ status: 401 });
        expect(await post(project, action, body(), "https://evil.example")).toMatchObject({ status: 403 });
      }
      // A version of another project is never a starting point.
      expect(await edit(project, patch, { from: other.first })).toMatchObject({ status: 404 });
      expect(await move(project, "undo", { from: other.first })).toMatchObject({ status: 409 });
      expect(await versionsOf(project.id)).toHaveLength(1);
      expect((await row(project.id)).historyRequestIds).toEqual([]);
    });

    it("refuses edits once the files are gone", async () => {
      const project = await readyProject();
      await db
        .update(projects)
        .set({ mediaExpiresAt: new Date(Date.now() - 1_000) })
        .where(eq(projects.id, project.id));
      expect(await edit(project, patchOf(setText("late")))).toMatchObject({
        status: 410,
        error: "media_expired",
      });
    });
  });
}
