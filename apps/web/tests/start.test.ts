// The box on the dashboard and what it says about a run, without a browser.
import { describe, expect, it, vi } from "vitest";
import type { Project } from "../src/lib/project-client.ts";
import type { ExportState } from "../src/lib/render-client.ts";
import { creditLines, creditsOf, describeRun } from "../src/lib/run-progress.ts";
import { createStart, type StartChoice } from "../src/lib/start-client.ts";

const choice: StartChoice = { mode: "full", model: "opus", pace: "gentle", format: "auto", style: "paper", footage: false, wish: " " };
const picture = (name: string, note = "", size = 4) => ({ id: name, note, file: new File([new Uint8Array(size)], name, { type: "image/png" }) });

function start(changes: Partial<StartChoice> = {}, pictures = [picture("IMG_1.png"), picture("b.png", "  After  ")], reference: File | null = null) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const puts: string[] = [];
  const answers: Record<string, (() => Response | Promise<Response>)[]> = {};
  const video: (number | "offline")[] = [];
  const run = createStart({ video: new File([new Uint8Array(9)], "clip.mp4"), pictures, reference, choice: { ...choice, ...changes } }, {
    readDuration: async () => 30,
    apiFetch: async (path, init) => {
      const kind = path.split("/").at(-1)!;
      calls.push({ path: kind, body: init?.body ? JSON.parse(String(init.body)) : {} });
      const next = answers[kind]?.shift();
      if (next) return next();
      if (kind === "presign") return Response.json({ projectId: "p1", uploadUrl: "https://r2/video", contentType: "video/mp4" });
      if (kind === "reference") return Response.json({ referenceId: "r1", uploadUrl: "https://r2/reference", contentType: "video/mp4" });
      if (kind === "assets") return Response.json({ assetId: "a1", uploadUrl: "https://r2/picture" });
      return Response.json({}, { status: 202 });
    },
    put: async ({ url }) => {
      puts.push(url);
      const answer = url.endsWith("video") ? (video.shift() ?? 200) : 200;
      if (answer === "offline") throw new Error("offline");
      return answer;
    },
  });
  return { run: () => run(new AbortController().signal, vi.fn()), calls, puts, answers, video };
}

describe("the start", () => {
  it("sends the chosen speech provider with the upload only", async () => {
    const { run, calls } = start({ speech: "whisper" }, []);
    await run();
    expect(calls[0]).toMatchObject({ path: "presign", body: { sttProvider: "whisper" } });
    expect(calls[1]!.body).not.toHaveProperty("speech");
  });

  it("notes the wishes before the file and starts only when all has arrived", async () => {
    const { run, calls } = start({ wish: "Calm" });
    expect(await run()).toEqual({ ok: true, projectId: "p1", processing: null, lostFiles: [] });
    const paths = calls.map(({ path }) => path);
    expect(paths.slice(0, 2)).toEqual(["presign", "run"]);
    expect(paths.at(-1)).toBe("ingest");
    expect(calls[1]!.body).toEqual({ mode: "full", model: "opus", pace: "gentle", format: "auto", style: "paper", footage: false, wish: "Calm" });
    expect(calls[0]!.body).not.toHaveProperty("sttProvider");
    // A picture without a note is named by its file.
    expect(calls.filter(({ path }) => path === "assets").map(({ body }) => body.description)).toEqual(["IMG_1", "After"]);
  });

  it("sends the tag of a comparison only if there is one", async () => {
    for (const [tag, sent] of [["Invoices", { tag: "Invoices" }], ["  ", {}]] as const) {
      const { run, calls } = start({ tag });
      await run();
      expect(calls[1]!.body).toEqual({ mode: "full", model: "opus", pace: "gentle", format: "auto", style: "paper", footage: false, ...sent });
    }
  });

  it("does not send a picture twice when it tries again", async () => {
    const { run, calls, video } = start();
    video.push("offline");
    expect(await run()).toEqual({ ok: false, error: "failed" });
    expect(calls.map(({ path }) => path)).not.toContain("ingest");
    expect(await run()).toMatchObject({ ok: true });
    expect(calls.filter(({ path }) => path === "assets")).toHaveLength(2);
    expect(calls.filter(({ path }) => path === "ingest")).toHaveLength(1);
  });

  it("goes on without a picture that cannot be used, and says so", async () => {
    const { run, answers } = start();
    answers.assets = [() => Response.json({ error: "too_many_images" }, { status: 409 })];
    expect(await run()).toMatchObject({ ok: true, lostFiles: [expect.stringMatching(/^IMG_1\.png: /)] });
  });

  it("sends nothing more if the wishes were not saved", async () => {
    const { run, answers, puts } = start();
    answers.run = [() => Response.json({}, { status: 401 })];
    expect(await run()).toEqual({ ok: false, error: "signed_out" });
    expect(puts).toEqual([]);
  });

  it("sends the reference with the word that it may be used, and reads it before the video", async () => {
    const { run, calls, puts } = start({ mode: "captions" }, [], new File([new Uint8Array(5)], "look.mov"));
    expect(await run()).toMatchObject({ ok: true, lostFiles: [] });
    expect(calls.map(({ path }) => path)).toEqual(["presign", "reference", "run", "start", "ingest"]);
    expect(calls[1]!.body).toEqual({ filename: "look.mov", contentLength: 5, rightsConfirmed: true });
    expect(calls[2]!.body).toMatchObject({ style: "paper", referenceId: "r1" });
    expect(puts).toContain("https://r2/reference");
  });

  it("goes on without a reference that cannot be used, and says so", async () => {
    const look = (size = 5, name = "look.mp4") => new File([new Uint8Array(size)], name);
    const refused = start({ mode: "captions" }, [], look());
    refused.answers.reference = [() => Response.json({ error: "too_many_styles" }, { status: 409 })];
    expect(await refused.run()).toMatchObject({ ok: true, lostFiles: [expect.stringMatching(/^look\.mp4: You have 20 styles/)] });
    expect(refused.calls.find(({ path }) => path === "run")!.body).not.toHaveProperty("referenceId");
    expect(await start({ mode: "captions" }, [], look(5, "look.txt")).run()).toMatchObject({ ok: true, lostFiles: [expect.stringContaining("Please choose an MP4")] });
    const late = start({ mode: "captions" }, [], look());
    late.answers.start = [() => Response.json({}, { status: 502 })];
    expect(await late.run()).toMatchObject({ ok: true, lostFiles: [expect.stringContaining("could not be sent")] });
    expect(late.calls.at(-1)!.path).toBe("ingest");
  });

  it("does not send a reference twice when it tries again", async () => {
    const { run, calls, video } = start({ mode: "captions" }, [], new File([new Uint8Array(5)], "look.mp4"));
    video.push("offline");
    expect(await run()).toEqual({ ok: false, error: "failed" });
    expect(await run()).toMatchObject({ ok: true });
    expect(calls.filter(({ path }) => path === "start")).toHaveLength(1);
    expect(calls.findLast(({ path }) => path === "run")!.body).toMatchObject({ referenceId: "r1" });
  });

  it("leaves pictures out of a video with captions only", async () => {
    const { run, calls } = start({ mode: "captions" });
    expect(await run()).toMatchObject({ ok: true });
    expect(calls.map(({ path }) => path)).toEqual(["presign", "run", "ingest"]);
  });
});

describe("the progress", () => {
  type Run = NonNullable<Project["run"]>;
  const run = (changes: Partial<Run> = {}): Run => ({
    mode: "full", model: "sonnet", pace: "gentle", format: "auto", style: "paper", footage: true, step: "waiting", note: null, checks: null, errorCode: null, renderJobId: null, hasReference: false, leftOut: [], ...changes,
  });
  const at = (changes: Partial<Run>, render: ExportState | null = null, status: Project["status"] = "ready") =>
    describeRun({ status, errorCode: null, run: run(changes) }, render);
  const now = (progress: ReturnType<typeof at>) => progress.steps.find(({ state }) => state === "now")?.label;
  const render = (changes: Partial<ExportState>): ExportState => ({ status: "rendering", progressPct: 40, errorCode: null, checks: null, downloadUrl: null, ...changes });

  it("names one step after the other", () => {
    expect(now(at({}, null, "ingesting"))).toBe("Listening to your words");
    expect(now(at({ step: "planning" }))).toBe("Planning and improving the edit");
    expect(now(at({ step: "storyboard" }))).toBe("Understanding your speech");
    expect(now(at({ step: "clips" }))).toBe("Finding clips");
    expect(now(at({ step: "graphics" }))).toBe("Drawing motion graphics");
    expect(at({ step: "clips" }).steps.map(({ label }) => label)).not.toContain("Drawing motion graphics");
    expect(now(at({ step: "checking" }))).toBe("Looking at the result");
    expect(at({ footage: false }).steps.map(({ label }) => label)).not.toContain("Finding clips");
    expect(at({ mode: "captions" }).steps).toHaveLength(2);
    expect(at({ step: "rendering" }, render({}))).toMatchObject({ percent: 40, isRunning: true, failure: null });
  });

  it("ends with the video, or with what can be done", () => {
    const done = at({ step: "rendering", note: "no_ideas" }, render({ status: "completed", downloadUrl: "https://r2/x" }));
    expect(done).toMatchObject({ videoUrl: "https://r2/x", isRunning: false, percent: null, note: expect.stringContaining("captions") });
    expect(done.steps.every(({ state }) => state === "done")).toBe(true);
    expect(at({ step: "failed", errorCode: "worker_unreachable" })).toMatchObject({ isRunning: false, failure: { retry: "run", message: "The export service is not running." } });
    expect(at({ step: "rendering" }, render({ status: "failed", errorCode: "render_deadline" }))).toMatchObject({ isRunning: false, failure: { retry: "run" } });
    expect(describeRun({ status: "failed", errorCode: "media_no_audio", run: run() }, null)).toMatchObject({ failure: { retry: null } });
    expect(describeRun({ status: "failed", errorCode: "ingest_deadline", run: run() }, null)).toMatchObject({ failure: { retry: "ingest" } });
    expect(at({}, null, "uploading")).toMatchObject({ isRunning: false, failure: { retry: "ingest" } });
  });

  it("says what the last look found, and what was measured in the file", () => {
    const look = (checks: Partial<NonNullable<Run["checks"]>>, measured: Partial<NonNullable<ExportState["checks"]>> | null = null) => {
      const { checked, warnings } = at(
        { step: "rendering", checks: { skipped: null, stills: 9, found: 0, fixed: 0, ...checks } },
        render({ status: "completed", downloadUrl: "https://r2/x", checks: measured && { loudness: -14, blackMs: 0, cutWords: 0, cutFaceFrames: 0, ...measured } }),
      );
      return [checked, ...warnings];
    };
    expect(look({})).toEqual(["The AI looked at 9 pictures of the finished edit and found nothing wrong."]);
    expect(look({ found: 1, fixed: 1 })).toEqual(["The AI looked at 9 pictures of the finished edit, found one problem and fixed it."]);
    expect(look({ found: 3, fixed: 2 })[0]).toContain("found 3 problems. 2 could be fixed, so please watch");
    expect(look({ skipped: "no_eyes" })[0]).toContain("cannot see pictures");
    expect(look({}, {})).toHaveLength(1);
    expect(look({}, { loudness: -25.3, blackMs: 700, cutWords: 1, cutFaceFrames: 60 }).slice(1)).toEqual([
      "It is quieter than usual (-25.3 LUFS).", "The picture is black for 0.7 s.", "A cut goes through one word.", "A face is cut by the edge for 2 s.",
    ]);
    expect(look({}, { loudness: null, cutFaceFrames: 2 }).slice(1)).toEqual(["No sound could be measured."]);
    expect(at({ step: "checking", checks: null }).checked).toBeNull();
  });

  it("credits only what the video shows, once", () => {
    const stock = (id: string, credit: string | null) => ({ id, credit, sourceUrl: `https://x/${id}` });
    const words = [1, 2].map((n) => ({ id: `w_${n}`, text: "word", startMs: n * 1_000, endMs: n * 1_000 + 500, deleted: false }));
    const clip = (assetId: string) => ({ id: assetId, firstWordId: "w_1", lastWordId: "w_2", layout: "cover", framing: { move: "hold", wordId: null }, elements: [{ kind: "clip", assetId }], reveals: [] });
    const project = {
      assets: [stock("a", "Coverr"), stock("b", "Coverr"), stock("c", "Ann, CC BY"), stock("d", null)],
      current: { edl: { words, keepSegments: [{ startMs: 0, endMs: 3_000 }], scenes: ["a", "b", "d"].map(clip) } },
    } as unknown as Project;
    expect(creditsOf(project)).toEqual([{ credit: "Coverr", url: "https://x/a" }]);
    // Each file of Wikimedia has a page of its own, also from the same author.
    const page = (id: string) => `https://commons.wikimedia.org/wiki/File:${id}`;
    const assets = project.assets.map((asset) => ({ ...asset, sourceUrl: page(asset.id) }));
    expect(creditLines(creditsOf({ ...project, assets }))).toBe(`Coverr: ${page("a")}\nCoverr: ${page("b")}`);
    expect(creditLines([{ credit: "Ann", url: null }])).toBe("Ann");
  });
});
