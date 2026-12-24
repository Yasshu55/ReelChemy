import type { EdlOperation } from "@reelchemy/edl";
import { describe, expect, it, vi } from "vitest";
import type { EditState } from "../src/db/versions.ts";
import { createEditStore } from "../src/lib/edit-store.ts";
import { formatFrame, movePlayhead } from "../src/lib/playhead.ts";
import { readProject } from "../src/lib/project-client.ts";
import { getTranscriptRows } from "../src/lib/transcript.ts";

const keeps = (...parts: [number, number][]) =>
  parts.map(([startMs, endMs]) => ({ id: `seg_${startMs}`, startMs, endMs }));

describe("the playhead after a cut", () => {
  const before = keeps([0, 1_000], [2_000, 3_000]);
  it("stays on the same picture", () => {
    // Output frame 40 shows source frame 70.
    expect(movePlayhead(before, keeps([0, 3_000]), 40)).toBe(70);
    expect(movePlayhead(before, keeps([500, 1_000], [2_000, 3_000]), 40)).toBe(25);
    expect(movePlayhead(before, before, 40)).toBe(40);
  });
  it("goes to the next picture if its own was removed", () => {
    expect(movePlayhead(before, keeps([0, 1_000], [2_500, 3_000]), 40)).toBe(30);
    expect(movePlayhead(before, keeps([0, 1_000]), 40)).toBe(29);
  });
  it("stays inside the video", () => {
    expect(movePlayhead(before, keeps([0, 500]), 500)).toBe(14);
  });
});

it("writes times with tenths", () => {
  expect([0, 3, 75, 299, 1_800].map(formatFrame)).toEqual([
    "0:00.0", "0:00.1", "0:02.5", "0:09.9", "1:00.0",
  ]);
});

describe("reading a project", () => {
  const read = (status: number, body: unknown = {}) =>
    readProject(vi.fn(async () => Response.json(body, { status })), "p");
  it("explains why it cannot be edited", async () => {
    for (const [status, problem] of [
      [401, "signed_out"], [404, "not_found"], [410, "media_expired"], [500, "failed"],
    ] as const) {
      expect(await read(status)).toEqual({ ok: false, problem });
    }
    expect(await read(200, { current: null, media: null })).toEqual({ ok: false, problem: "not_ready" });
    const offline = () => Promise.reject(new TypeError("offline"));
    expect(await readProject(offline, "p")).toEqual({ ok: false, problem: "failed" });
  });
  it("returns the current edit and the media", async () => {
    const body = { current: { versionId: "v" }, media: { masterUrl: "m" } };
    expect(await read(200, body)).toMatchObject({ ok: true, ...body });
  });
});

describe("the transcript", () => {
  const word = (id: string, startMs: number, endMs: number, deleted = false) => ({
    id, text: id, startMs, endMs, deleted, confidence: 1, isFiller: false,
    timing: "measured" as const, emphasis: "none" as const,
  });
  const layout = (edl: Parameters<typeof getTranscriptRows>[0]) =>
    getTranscriptRows(edl).map((row) => [row.id, row.cut, row.words.map(({ id }) => id).join(" ")]);

  it("puts every word in its part, kept or cut", () => {
    expect(
      layout({
        keepSegments: keeps([0, 1_000], [3_000, 4_000], [5_000, 5_300]),
        manualCuts: keeps([1_500, 2_500]),
        words: [word("a", 0, 400), word("b", 1_600, 2_000), word("c", 3_100, 3_500)],
      }),
    ).toEqual([
      ["seg_0", false, "a"], ["seg_1500", true, "b"], ["seg_3000", false, "c"], ["seg_5000", false, ""],
    ]);
  });
  it("shows a removed word after the part before it, or first of all", () => {
    expect(
      layout({
        keepSegments: keeps([500, 1_000], [2_000, 3_000]),
        manualCuts: [],
        words: [word("um", 0, 400, true), word("a", 600, 900), word("uh", 1_100, 1_900, true), word("b", 2_000, 2_400)],
      }),
    ).toEqual([["seg_500", false, "um a uh"], ["seg_2000", false, "b"]]);
  });
  it("shows a word across a cut once, where most of it is", () => {
    expect(
      layout({ keepSegments: keeps([0, 1_000], [1_200, 3_000]), manualCuts: [], words: [word("a", 900, 1_800)] }),
    ).toEqual([["seg_0", false, ""], ["seg_1200", false, "a"]]);
  });
});

describe("saving edits", () => {
  const state = (versionId: string, versionNumber = 1) =>
    ({ current: { versionId, versionNumber, edl: {} }, canUndo: false, canRedo: false }) as unknown as EditState;
  const text = (value: string): EdlOperation => ({ op: "update_word_text", wordId: "w", text: value });
  /** Answers each POST in turn. A GET shows version "latest". */
  const setUp = (...answers: (Response | "lost")[]) => {
    const sent: { path: string; body: Record<string, unknown> }[] = [];
    const apiFetch = vi.fn(async (path: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json({ ...state("latest", 9), media: {} });
      sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const answer = answers.shift();
      if (!answer || answer === "lost") throw new TypeError("offline");
      return answer;
    });
    const wait = vi.fn(async () => undefined);
    const store = createEditStore({ apiFetch, projectId: "p", initial: state("v1"), wait });
    return { store, sent, wait };
  };

  it("sends changes in order, each from the version before it", async () => {
    const { store, sent } = setUp(Response.json(state("v2")), Response.json(state("v3")), Response.json(state("v2")));
    const seen: number[] = [];
    store.subscribe(() => seen.push(store.getSnapshot().pending));
    const all = [store.edit("One", text("a")), store.edit("Two", text("b")), store.undo()];
    expect(store.getSnapshot().pending).toBe(3);
    await Promise.all(all);
    expect(sent.map(({ path, body }) => [path, body.expectedVersionId])).toEqual([
      ["/api/projects/p/edl/manual", "v1"], ["/api/projects/p/edl/manual", "v2"], ["/api/projects/p/edl/undo", "v3"],
    ]);
    expect(sent[0]?.body.patch).toEqual({ summary: "One", operations: [text("a")] });
    expect(store.getSnapshot()).toEqual({ saved: state("v2"), pending: 0, asking: false, problem: null });
    expect(seen.at(-1)).toBe(0);
  });

  it.each([["lost answer", "lost"], ["server error", Response.json({}, { status: 500 })]] as const)(
    "repeats the same request once after a %s",
    async (_name, failure) => {
      const { store, sent, wait } = setUp(failure, Response.json(state("v2")));
      await store.edit("One", text("a"));
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]);
      expect(wait).toHaveBeenCalledOnce();
      expect(store.getSnapshot()).toMatchObject({ saved: { current: { versionId: "v2" } }, problem: null });
    },
  );

  it("shows the saved version after a conflict and drops what was built on it", async () => {
    const stale = Response.json({ error: "stale_version" }, { status: 409 });
    const { store, sent } = setUp(stale, Response.json(state("v10")));
    await Promise.all([store.edit("One", text("a")), store.edit("Two", text("b"))]);
    expect(sent).toHaveLength(1);
    expect(store.getSnapshot()).toMatchObject({
      saved: { current: { versionId: "latest", versionNumber: 9 } },
      pending: 0,
    });
    expect(store.getSnapshot().problem).toContain("changed somewhere else");
    // The next change starts from there and works.
    await store.edit("Three", text("c"));
    expect(sent[1]?.body.expectedVersionId).toBe("latest");
    expect(store.getSnapshot().problem).toBeNull();
  });

  it("explains a refusal and gives up after two lost answers", async () => {
    const zero = Response.json({ error: "zero_frames" }, { status: 422 });
    const { store, sent } = setUp(zero, "lost", "lost");
    await store.edit("One", text("a"));
    expect(store.getSnapshot().problem).toBe("That would remove the whole video.");
    await store.edit("Two", text("b"));
    expect(sent).toHaveLength(3);
    expect(store.getSnapshot().problem).toContain("not saved");
    store.dismiss();
    expect(store.getSnapshot().problem).toBeNull();
  });

  it("takes over a version that another request made, in turn", async () => {
    const { store, sent } = setUp(Response.json(state("v2")), Response.json(state("v4")));
    const all = [store.edit("One", text("a")), store.replace(async () => state("v3")), store.edit("Two", text("b"))];
    expect(store.getSnapshot().pending).toBe(3);
    await Promise.all(all);
    expect(sent.map(({ body }) => body.expectedVersionId)).toEqual(["v1", "v3"]);
    // Without a new version it shows what is really saved.
    await store.replace(async () => null);
    await store.replace(async () => {
      throw new Error("offline");
    });
    expect(store.getSnapshot()).toMatchObject({ pending: 0, problem: null, saved: { current: { versionId: "latest" } } });
  });

  describe("by the AI", () => {
    const done = (versionId: string) => Response.json({ ...state(versionId), summary: "Done" });
    const refused = (error: string, status: number, summary?: string) =>
      Response.json({ error, summary }, { status });

    it("takes its turn among other changes", async () => {
      const { store, sent } = setUp(Response.json(state("v2")), done("v3"), Response.json(state("v4")));
      const all = [store.edit("One", text("a")), store.ask("shorter"), store.edit("Two", text("b"))] as const;
      expect(store.getSnapshot()).toMatchObject({ pending: 3, asking: true });
      expect(await all[1]).toEqual({ ok: true, summary: "Done", versionId: "v3" });
      expect(store.getSnapshot()).toMatchObject({ pending: 1, asking: false });
      await all[2];
      expect(sent.map(({ path, body }) => [path.split("/").at(-1), body.expectedVersionId])).toEqual([
        ["manual", "v1"], ["prompt", "v2"], ["manual", "v3"],
      ]);
      expect(sent[1]?.body.prompt).toBe("shorter");
    });

    it("passes on a refusal and does not ask twice", async () => {
      const { store, sent } = setUp(
        refused("no_edit", 422, "I cannot add music."), refused("llm_unavailable", 502), refused("rate_limited", 429),
      );
      expect(await store.ask("a")).toEqual({ ok: false, message: "I cannot add music." });
      expect(await store.ask("b")).toMatchObject({ message: expect.stringContaining("not changed") as string });
      expect(await store.ask("c")).toMatchObject({ message: expect.stringContaining("wait a few minutes") as string });
      expect(sent).toHaveLength(3);
      // The chat shows it, not the history.
      expect(store.getSnapshot()).toMatchObject({ pending: 0, asking: false, problem: null });
    });

    it("asks with the same ID after a lost answer, until the edit is there", async () => {
      const running = refused("already_requested", 409);
      const { store, sent } = setUp("lost", running, done("latest"));
      expect(await store.ask("a")).toEqual({ ok: true, summary: "Done", versionId: "latest" });
      expect(sent).toHaveLength(3);
      expect(new Set(sent.map(({ body }) => body.requestId)).size).toBe(1);
    });

    it("says so if the answer stays lost, and drops what was built on it", async () => {
      const { store, sent } = setUp("lost", "lost");
      const [reply] = await Promise.all([store.ask("a"), store.edit("One", text("a"))]);
      expect(reply).toEqual({ ok: false, message: expect.stringContaining("was lost") as string });
      expect(sent).toHaveLength(2);
      expect(store.getSnapshot().saved.current.versionId).toBe("latest");
    });

    it("keeps a change made while waiting if the AI changed nothing", async () => {
      const { store, sent } = setUp(refused("no_edit", 422, "No."), Response.json(state("v2")));
      const project = vi.spyOn(Response, "json");
      project.mockReturnValueOnce(new Response(JSON.stringify({ ...state("v1"), media: {} })));
      await Promise.all([store.ask("a"), store.edit("One", text("a"))]);
      project.mockRestore();
      expect(sent.map(({ body }) => body.expectedVersionId)).toEqual(["v1", "v1"]);
      expect(store.getSnapshot().problem).toBeNull();
    });
  });
});
