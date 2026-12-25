// Makes a video that shows only where the people are: white on black. With it
// the composition can put words behind them. On this computer, for free.
import path from "node:path";
import { type CutoutPart, type CutoutShot, FPS, type SeenShot, shotsIn, type Stretch, type View } from "@reelchemy/edl";
import type { WorkerEnv } from "../env.ts";
import { ProcessError, runProcess } from "../process.ts";
import { createThreads, THREADS } from "../threads.ts";
import { type Guess, type Picture, type Region, SIDE } from "./matte.ts";
import type { Question } from "./thread.ts";

/** The longer side. An outline needs less detail than the picture. */
const LENGTH = 960;
const TIMEOUT_MS = 1_800_000;
/** The outline is looked for in every second frame, and in between it is halfway. */
const EVERY = 2;
/** Room around the faces, in widths and heights of a face. */
const [BESIDE, ABOVE] = [3, 0.9];
/** So much of a face must be found as a person, and so little of the head may be doubtful. */
const [LEAST_FACE, MOST_DOUBT] = [0.75, 0.25];

interface Master {
  masterFile: string;
  picture: { width: number; height: number };
}
export interface Cutout {
  /** The outlines of all parts, one after the other. */
  file: string;
  parts: CutoutPart[];
}

function sizeOf({ width, height }: Master["picture"]) {
  const scale = Math.min(1, LENGTH / Math.max(width, height));
  const even = (length: number) => Math.max(2, Math.round((length * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** Everybody in a shot, with their arms. The same for the whole shot, so the outline does not jump. */
export function regionOf({ faces }: Pick<SeenShot, "faces">, { width, height }: { width: number; height: number }): Region | null {
  if (faces.length === 0) return null;
  const left = Math.max(0, Math.min(...faces.map((face) => face.x - BESIDE * face.width)));
  const right = Math.min(100, Math.max(...faces.map((face) => face.x + (1 + BESIDE) * face.width)));
  const top = Math.max(0, Math.min(...faces.map((face) => face.y - ABOVE * face.height)));
  const x = Math.floor((left / 100) * width);
  const y = Math.floor((top / 100) * height);
  return { x, y, width: Math.ceil((right / 100) * width) - x, height: height - y };
}

/**
 * How sure the guess is around the heads, because words are only ever behind
 * those: the share of the face that is a person, and how much of the outline
 * is neither yes nor no. The worst head counts.
 */
export function judge(guessed: Guess, region: Region, faces: SeenShot["faces"], size: { width: number; height: number }) {
  const place = (percent: number, length: number, start: number, wide: number) =>
    Math.min(SIDE - 1, Math.max(0, Math.round((((percent / 100) * length - start) / wide) * SIDE)));
  const heads = faces.map(({ x, y, width, height }) => {
    const [left, right] = [x - 0.3 * width, x + 1.3 * width].map((at) => place(at, size.width, region.x, region.width)) as [number, number];
    const [top, bottom] = [y - 0.5 * height, y + 0.8 * height].map((at) => place(at, size.height, region.y, region.height)) as [number, number];
    const [middle, eyes] = [place(x + width / 2, size.width, region.x, region.width), place(y + height * 0.45, size.height, region.y, region.height)];
    const reach = Math.max(1, Math.round(((width / 100) * size.width * 0.2 * SIDE) / region.width));
    let [person, doubt, face, count] = [0, 0, 0, 0];
    for (let row = top; row <= bottom; row += 1) {
      for (let column = left; column <= right; column += 1) {
        const value = guessed[row * SIDE + column]!;
        if (value > 0.5) person += 1;
        if (value > 0.15 && value < 0.85) doubt += 1;
        if (Math.abs(column - middle) > reach || Math.abs(row - eyes) > reach) continue;
        face += value;
        count += 1;
      }
    }
    return { face: count === 0 ? 0 : face / count, doubt: person === 0 ? 1 : doubt / person, ...measureHead(guessed, middle, eyes) };
  });
  return {
    face: Math.min(1, ...heads.map(({ face }) => face)),
    doubt: Math.max(0, ...heads.map(({ doubt }) => doubt)),
    /** In steps of the guess. */
    heads: heads.map(({ top, left, right }) => ({ top, left, right })),
  };
}

/** From a point between the eyes: up to the end of the hair, and to both sides. */
function measureHead(guessed: Guess, column: number, row: number) {
  const isPerson = (x: number, y: number) => (guessed[y * SIDE + x] ?? 0) > 0.4;
  let [left, right, top] = [column, column, row];
  while (left > 0 && isPerson(left - 1, row)) left -= 1;
  while (right < SIDE - 1 && isPerson(right + 1, row)) right += 1;
  // Hair is not above the eyes only, so the whole width counts.
  const isRow = (y: number) => {
    for (let x = left; x <= right; x += 1) if (isPerson(x, y)) return true;
    return false;
  };
  while (top > 0 && isRow(top - 1)) top -= 1;
  return { top, left, right };
}

type Judgement = ReturnType<typeof judge>;
const median = (values: number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Where each head is during a shot, in percent of the picture. */
function headsOf({ faces, seen }: Pick<CutoutShot, "faces"> & { seen: Judgement[] }, size: { width: number; height: number }): CutoutPart["heads"] {
  const region = regionOf({ faces }, size);
  if (!region) return [];
  const percent = (at: number, start: number, length: number, whole: number) => Math.min(100, Math.max(0, ((start + (at / SIDE) * length) / whole) * 100));
  return faces.map((face, index) => {
    const all = seen.flatMap(({ heads }) => heads[index] ?? []);
    const x = percent(Math.min(...all.map(({ left }) => left)), region.x, region.width, size.width);
    const right = percent(Math.max(...all.map(({ right: end }) => end)) + 1, region.x, region.width, size.width);
    const y = percent(Math.min(...all.map(({ top }) => top)), region.y, region.height, size.height);
    return { x, y, width: Math.max(0, right - x), height: Math.max(0, Math.min(100, face.y + face.height) - y) };
  });
}

/** A promise that somebody else keeps. */
function promised<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** A few promises in a row. Who adds waits while it is full, and who takes gets them in order. */
function createQueue<T>(most: number) {
  const waiting: Promise<T>[] = [];
  let [isEnded, change] = [false, promised<void>()];
  const changed = () => {
    const before = change;
    change = promised<void>();
    before.resolve();
  };
  return {
    async add(value: Promise<T>) {
      while (waiting.length >= most && !isEnded) await change.promise;
      waiting.push(value);
      changed();
    },
    end() {
      isEnded = true;
      changed();
    },
    async *take() {
      for (;;) {
        while (waiting.length === 0 && !isEnded) await change.promise;
        const next = waiting[0];
        if (!next) return;
        const value = await next;
        waiting.shift();
        changed();
        yield value;
      }
    },
  };
}

/**
 * Finds the people during some stretches of a master.
 *
 * @param views who is where, from the edit
 * @returns null if nobody is known to be there
 */
export async function cutOut(
  env: Pick<WorkerEnv, "FFMPEG_PATH">,
  { masterFile, picture }: Master,
  { stretches, views }: { stretches: readonly Stretch[]; views: readonly Pick<View, "startMs" | "endMs" | "faces">[] },
  directory: string,
  { signal }: { signal: AbortSignal },
): Promise<Cutout | null> {
  const plans = stretches.map((stretch) => ({ ...stretch, shots: shotsIn(stretch, views).map((shot) => ({ ...shot, seen: [] as Judgement[] })) }));
  if (plans.every(({ shots }) => shots.every(({ faces }) => faces.length === 0))) return null;
  const size = sizeOf(picture);
  const bytes = size.width * size.height * 3;
  const file = path.join(directory, "cutout.mp4");
  const threads = createThreads<Question, Guess | Uint8Array>(new URL("./thread.ts", import.meta.url));
  const stop = new AbortController();
  const all = AbortSignal.any([signal, stop.signal]);
  // Enough for every thread, and for the frame that waits for the one after it.
  const queue = createQueue<Uint8Array>(THREADS * 3 + EVERY);

  /** Looks at one shot, frame by frame. */
  const look = ({ startFrame, endFrame, faces, seen }: CutoutShot & { seen: Judgement[] }) => {
    const region = regionOf({ faces }, size);
    const guesses = new Map<number, ReturnType<typeof promised<Guess>>>();
    const placeOf = (frame: number) => {
      const known = guesses.get(frame) ?? promised<Guess>();
      guesses.set(frame, known);
      return known;
    };
    return async (frame: number, view: Picture): Promise<Uint8Array> => {
      if (!region) return new Uint8Array(size.width * size.height);
      // Taken before anything is waited for. A quick later frame forgets this one below.
      const [before, own, after] = [frame - 1, frame, frame + 1].map((at) => (at >= startFrame && at < endFrame ? placeOf(at) : null));
      let guessed: Guess;
      if ((frame - startFrame) % EVERY === 0 || frame === endFrame - 1) {
        const { answer } = await threads.ask({ picture: view, region });
        guessed = (await answer) as Guess;
        if ((frame - startFrame) % (EVERY * 5) === 0) seen.push(judge(guessed, region, faces, size));
        own!.resolve(guessed);
      } else {
        const [earlier, later] = await Promise.all([before!.promise, after!.promise]);
        guessed = earlier.map((value, i) => (value + later[i]!) / 2);
      }
      const { answer } = await threads.ask({ picture: view, region, guessed });
      guesses.delete(frame - 2 * EVERY);
      return (await answer) as Uint8Array;
    };
  };

  const read = async () => {
    for (const { startFrame, endFrame, shots } of plans) {
      const lookers = shots.map((shot) => ({ last: shot.endFrame, outline: look(shot) }));
      let frame = startFrame;
      let [pixels, filled] = [new Uint8Array(bytes), 0];
      await runProcess(
        env.FFMPEG_PATH,
        [
          // Half a frame early, so that rounding never skips the first one.
          ...["-v", "error", "-nostdin", ...(startFrame > 0 ? ["-ss", ((startFrame - 0.5) / FPS).toFixed(4)] : []), "-i", `file:${masterFile}`],
          ...["-frames:v", String(endFrame - startFrame), "-vf", `scale=${size.width}:${size.height}:flags=area`],
          ...["-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        ],
        {
          signal: all,
          timeoutMs: TIMEOUT_MS,
          onOutput: async (chunk) => {
            for (let at = 0; at < chunk.length; ) {
              const part = chunk.subarray(at, at + bytes - filled);
              pixels.set(part, filled);
              at += part.length;
              filled += part.length;
              if (filled < bytes) continue;
              const made = lookers.find(({ last }) => frame < last)!.outline(frame, { pixels, ...size });
              made.catch(() => stop.abort());
              await queue.add(made);
              frame += 1;
              [pixels, filled] = [new Uint8Array(bytes), 0];
            }
          },
        },
      );
      if (frame !== endFrame) throw new ProcessError("failed", "frames are missing");
    }
    queue.end();
  };
  const write = () => runProcess(
    env.FFMPEG_PATH,
    [
      ...["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${size.width}x${size.height}`, "-r", String(FPS), "-i", "pipe:0"],
      ...["-vf", "scale=out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709"],
      // The same keyframes as the master, so both find a frame equally fast.
      ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "15", "-bf", "0"],
      ...["-map_metadata", "-1", "-movflags", "+faststart", `file:${file}`],
    ],
    { signal: all, timeoutMs: TIMEOUT_MS, input: queue.take() },
  );
  // Whoever fails first ends the other. Both must have ended before the folder is deleted.
  const guard = (work: Promise<unknown>) => work.catch((error: unknown) => {
    stop.abort();
    queue.end();
    throw error;
  });
  try {
    const results = await Promise.allSettled([guard(read()), guard(write())]);
    signal.throwIfAborted();
    for (const result of results) if (result.status === "rejected") throw result.reason;
  } finally {
    await threads.close();
  }
  let offset = 0;
  const parts = plans.flatMap(({ shots }) => shots.map((shot): CutoutPart => {
    const { startFrame, endFrame, seen } = shot;
    const isGood = seen.length > 0 && median(seen.map(({ face }) => face)) >= LEAST_FACE && median(seen.map(({ doubt }) => doubt)) <= MOST_DOUBT;
    const part = { startFrame, endFrame, offset, isGood, heads: isGood ? headsOf(shot, size) : [] };
    offset += endFrame - startFrame;
    return part;
  }));
  return { file, parts };
}
