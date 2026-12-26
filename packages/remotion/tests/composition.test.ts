import { readdir, readFile } from "node:fs/promises";
import {
  buildSchedule,
  compileInitialEdl,
  type EdlV1,
  mapOutputFrameToSourceFrame,
} from "@reelchemy/edl";
import { Children, isValidElement, type ReactElement } from "react";
import { Composition, Html5Audio, OffthreadVideo, Sequence } from "remotion";
import { describe, expect, it } from "vitest";
import legacy from "../../../tests/fixtures/legacy-edl.json" with { type: "json" };
import { getVideoMetadata, TalkingHeadComp } from "../src/index.ts";
import { Music } from "../src/Music.tsx";
import { calculateMetadata, Root } from "../src/Root.tsx";

type Keep = [startMs: number, endMs: number];
type Props = Record<string, unknown>;
type El = ReactElement<Props>;

const toEdl = (keeps: Keep[]): EdlV1 => ({
  ...compileInitialEdl([], { sourceDurationMs: 60_000, silences: [] }),
  keepSegments: keeps.map(([startMs, endMs]) => ({
    id: `seg_${startMs}`,
    startMs,
    endMs,
  })),
});

/** Every element of `type` below `node`, with the sequences around it. */
const find = (node: unknown, type: unknown, parents: El[] = []): [El, El[]][] =>
  Children.toArray(node as El).flatMap((child) => {
    if (!isValidElement<Props>(child)) return [];
    const inside = child.type === Sequence ? [...parents, child] : parents;
    return [
      ...(child.type === type ? [[child, parents] as [El, El[]]] : []),
      ...find(child.props.children, type, inside),
    ];
  });

const draw = (keeps: Keep[]) => {
  const tree = TalkingHeadComp({
    edl: toEdl(keeps),
    videoUrl: "https://media.test/master.mp4",
    audioUrl: "blob:joined",
  });
  const videos = find(tree, OffthreadVideo).map(([video, parents]) => {
    expect(parents).toHaveLength(1);
    const { from, durationInFrames, premountFor } = parents[0]!.props;
    return {
      from: from as number,
      length: durationInFrames as number,
      premountFor,
      video: video.props,
    };
  });
  return { tree, videos };
};

type Videos = ReturnType<typeof draw>["videos"];

/** Where in the source, in frames, each video on screen is at an output frame. */
const positionsAt = (videos: Videos, frame: number) =>
  videos
    .filter(({ from, length }) => frame >= from && frame < from + length)
    .map(({ from, video }) => (video.trimBefore as number) + frame - from);
const shownAt = (videos: Videos, frame: number) =>
  positionsAt(videos, frame).map(Math.floor);

// Shapes from the timeline tests, with frames worked out by hand.
const fixtures: { name: string; keeps: Keep[]; parts: number[][] }[] = [
  // Each part is [output start, first source frame, frames].
  { name: "no cut", keeps: [[0, 1_000]], parts: [[0, 0, 30]] },
  {
    name: "a trimmed start and two cuts",
    keeps: [[200, 500], [1_000, 1_200], [3_000, 4_000]],
    parts: [[0, 6, 9], [9, 30, 6], [15, 90, 30]],
  },
  {
    name: "bounds between frame starts",
    keeps: [[10, 510], [1_010, 1_210]],
    parts: [[0, 1, 15], [15, 31, 6]],
  },
  {
    name: "a cut too short to remove a frame",
    keeps: [[0, 510], [520, 1_000]],
    parts: [[0, 0, 30]],
  },
  {
    name: "a keep too short to hold a frame",
    keeps: [[0, 500], [701, 730], [1_000, 1_100]],
    parts: [[0, 0, 15], [15, 30, 3]],
  },
];

describe.each(fixtures)("with $name", ({ keeps, parts }) => {
  const { tree, videos } = draw(keeps);
  const edl = toEdl(keeps);
  const schedule = buildSchedule(edl.keepSegments);

  it("plays exactly the kept source ranges, muted", () => {
    expect(
      videos.map(({ from, length }) => [from, ...shownAt(videos, from), length]),
    ).toEqual(parts);
    for (const { length, video } of videos) {
      expect(video).toMatchObject({
        src: "https://media.test/master.mp4",
        muted: true,
        durationInFrames: length,
        pauseWhenBuffering: true,
      });
    }
  });

  it("shows one frame at every position, the one the timeline names", () => {
    const { durationInFrames } = schedule;
    for (let frame = 0; frame < durationInFrames; frame++) {
      expect(shownAt(videos, frame)).toEqual([
        mapOutputFrameToSourceFrame(schedule, frame),
      ]);
    }
    expect(shownAt(videos, durationInFrames)).toEqual([]);
  });

  it("still names the right frame once a browser has rounded the time down", () => {
    for (let frame = 0; frame < schedule.durationInFrames; frame++) {
      const [position] = positionsAt(videos, frame);
      const microseconds = Math.floor((position! / 30) * 1e6);
      const wanted = mapOutputFrameToSourceFrame(schedule, frame)!;
      // Frame n starts at n / 30 s, compared here in whole numbers.
      expect(microseconds * 30).toBeGreaterThanOrEqual(wanted * 1e6);
      expect(microseconds * 30).toBeLessThan((wanted + 1) * 1e6);
    }
  });

  it("starts each part after the total length of the parts before it", () => {
    let total = 0;
    for (const { from, length } of videos) {
      expect(from).toBe(total);
      total += length;
    }
    expect(getVideoMetadata(edl).durationInFrames).toBe(total);
  });

  it("has one soundtrack, outside every cut and never trimmed", () => {
    const sounds = find(tree, Html5Audio);
    expect(sounds).toHaveLength(1);
    const [sound, parents] = sounds[0]!;
    expect(parents).toEqual([]);
    expect(sound.props).toEqual({
      src: "blob:joined",
      pauseWhenBuffering: true,
      acceptableTimeShiftInSeconds: 0.15,
    });
  });
});

describe("an old edit with sound effects", () => {
  const old = { ...(legacy as EdlV1), overlays: [] };

  it("has nothing but its speech to play", async () => {
    expect(old.sfx).toHaveLength(1);
    const tree = TalkingHeadComp({ edl: old, videoUrl: "v", audioUrl: "blob:joined" });
    expect(find(tree, Html5Audio).map(([sound]) => sound.props.src)).toEqual(["blob:joined"]);
    // And no component below it plays anything.
    const source = new URL("../src/", import.meta.url);
    const files = (await readdir(source, { recursive: true })).filter((name) => /\.tsx?$/.test(name));
    const texts = await Promise.all(files.map(async (name) => ({ name, text: await readFile(new URL(name.replaceAll("\\", "/"), source), "utf8") })));
    expect(texts.filter(({ text }) => /Audio\b.*from "remotion"/.test(text)).map(({ name }) => name).sort()).toEqual(["Music.tsx", "TalkingHeadComp.tsx"]);
    // The music plays only if the user chose a piece, and its file is there.
    const music = { assetId: "11111111-1111-4111-8111-111111111111", volume: 0.6, duck: 0.7 };
    expect(find(TalkingHeadComp({ edl: old, videoUrl: "v", audioUrl: "a", musicUrl: "m" }), Music)).toEqual([]);
    expect(find(TalkingHeadComp({ edl: { ...old, music }, videoUrl: "v", audioUrl: "a" }), Music)).toEqual([]);
    expect(find(TalkingHeadComp({ edl: { ...old, music }, videoUrl: "v", audioUrl: "a", musicUrl: "m" }), Music).map(([sound]) => sound.props.url)).toEqual(["m"]);
    expect(texts.filter(({ text }) => /\bsfx\b/.test(text))).toEqual([]);
  });
});

describe("the Player", () => {
  it("loads the next part before its cut", () => {
    const { videos } = draw([[0, 2_000], [3_000, 4_000]]);
    expect(videos.map((v) => v.premountFor)).toEqual([30, 30]);
  });

  it("keeps a part loaded when an earlier cut changes", () => {
    const keysOf = (keeps: Keep[]) =>
      find(draw(keeps).tree, Sequence).map(([el]) => el.key);
    const before = keysOf([[0, 2_000], [3_000, 4_000]]);
    const after = keysOf([[0, 1_000], [1_500, 2_000], [3_000, 4_000]]);
    expect(after).toContain(before[1]);
    expect(new Set(after).size).toBe(3);
  });
});

describe("the export", () => {
  const [composition] = find(Root(), Composition)[0]!;

  it("offers the video, and the page that draws one graphic", () => {
    expect(find(Root(), Composition).map(([{ props }]) => (props as { id: string }).id)).toEqual(["TalkingHead", "Graphic"]);
    expect(composition.props).toMatchObject({
      id: "TalkingHead",
      component: TalkingHeadComp,
      calculateMetadata,
    });
  });

  it("takes its size and length from the edit, not the defaults", async () => {
    const defaultProps = composition.props.defaultProps as Parameters<
      typeof TalkingHeadComp
    >[0];
    const metadata = await calculateMetadata({
      defaultProps,
      props: { ...defaultProps, edl: toEdl([[0, 500], [1_000, 1_200]]) },
      abortSignal: new AbortController().signal,
      compositionId: "TalkingHead",
      isRendering: true,
    });
    expect(metadata).toEqual({
      durationInFrames: 21,
      fps: 30,
      width: 1_080,
      height: 1_920,
      defaultCodec: "h264",
      defaultSampleRate: 48_000,
    });
  });
});
