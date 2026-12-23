import { describe, expect, it, vi } from "vitest";
import { formatFrame, movePlayhead } from "../src/lib/playhead.ts";
import { readProject } from "../src/lib/project-client.ts";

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
