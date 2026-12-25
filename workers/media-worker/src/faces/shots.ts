// Turns what was seen in single frames into shots with people in them.
import { FPS, MAX_FACES, MAX_SHOTS, type SeenShot } from "@reelchemy/edl";
import { overlap } from "./detect.ts";

/** In percent of the picture. */
export interface SeenFace {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Sample {
  frame: number;
  faces: SeenFace[];
}

/** A picture that changes this much is another shot, whoever is in it. */
export const SURE_CUT = 0.3;
/** Enough for a cut if the faces jump as well. Studios often look alike. */
const LIKELY_CUT = 0.03;
/** Enough if there are more or fewer faces afterwards. */
const POSSIBLE_CUT = 0.1;
/** A stretch without anybody that is shorter belongs to its neighbor. It is a flash or a turned head. */
const GLIMPSE_FRAMES = 15;
/** Someone who gets this much further than their own size is followed with a new crop. */
const FAR = 1.5;
/** Every crop has room for this much, in percent of the picture. */
const ROOM = { width: 22, height: 60 };
/** Two cuts this close are one flash. */
const FLASH_FRAMES = 4;
/** A person was seen this often, or in this share of the shot. */
const SEEN_OFTEN = 3;
const SEEN_SHARE = 0.4;
/** Faces that are much smaller than the largest are on a poster or in the background. */
const BACKGROUND = 0.35;
/** Shots whose people are this much in the same place get one crop. */
const SAME_PLACE = 0.55;

const right = ({ x, width }: SeenFace) => x + width;
const bottom = ({ y, height }: SeenFace) => y + height;
function join(a: SeenFace, b: SeenFace): SeenFace {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(right(a), right(b)) - x, height: Math.max(bottom(a), bottom(b)) - y };
}

/** Whether a face may have moved from one place to the other between two samples. */
function isNear(a: SeenFace, b: SeenFace): boolean {
  const size = Math.max(a.height, b.height) / Math.min(a.height, b.height);
  const across = Math.abs(a.x + a.width / 2 - b.x - b.width / 2) / Math.max(a.width, b.width);
  const down = Math.abs(a.y + a.height / 2 - b.y - b.height / 2) / Math.max(a.height, b.height);
  return size < 1.7 && across < 1 && down < 1;
}

/** The frames at which another shot begins, without the first one. */
export function sureCuts(scores: readonly number[]): number[] {
  const cuts: number[] = [];
  scores.forEach((score, frame) => {
    if (frame > 0 && score >= SURE_CUT && frame - (cuts.at(-1) ?? -Infinity) >= FLASH_FRAMES) cuts.push(frame);
  });
  return cuts;
}

/** Cuts between two samples that only the faces give away. */
function hiddenCuts(scores: readonly number[], samples: readonly Sample[], sure: readonly number[]): number[] {
  return samples.slice(1).flatMap((now, index) => {
    const before = samples[index]!;
    if (sure.some((cut) => cut > before.frame && cut <= now.frame)) return [];
    const [few, many] = before.faces.length <= now.faces.length ? [before.faces, now.faces] : [now.faces, before.faces];
    const isSame = few.every((face) => many.some((other) => isNear(face, other)));
    if (isSame && few.length === many.length) return [];
    let cut = before.frame + 1;
    for (let frame = cut; frame <= now.frame; frame += 1) if ((scores[frame] ?? 0) > (scores[cut] ?? 0)) cut = frame;
    return (scores[cut] ?? 0) >= (isSame ? POSSIBLE_CUT : LIKELY_CUT) ? [cut] : [];
  });
}

/** Follows each face through a shot. The result covers all of its places. */
function peopleIn(samples: readonly Sample[]): SeenFace[] {
  const people: { last: SeenFace; all: SeenFace; count: number }[] = [];
  for (const { faces } of samples) {
    const free = new Set(people);
    for (const face of faces) {
      const distance = ({ last }: { last: SeenFace }) => Math.hypot(last.x + last.width / 2 - face.x - face.width / 2, last.y + last.height / 2 - face.y - face.height / 2);
      const [person] = [...free].filter(({ last }) => isNear(last, face)).sort((a, b) => distance(a) - distance(b));
      if (person) {
        free.delete(person);
        Object.assign(person, { last: face, all: join(person.all, face), count: person.count + 1 });
      } else {
        people.push({ last: face, all: face, count: 1 });
      }
    }
  }
  const seen = people.filter(({ count }) => count >= Math.min(SEEN_OFTEN, Math.ceil(samples.length * SEEN_SHARE)));
  // Someone who was lost for a moment and found elsewhere is still one person.
  const single: SeenFace[] = [];
  for (const { all } of seen) {
    const same = single.findIndex((other) => overlap(other, all) > 0);
    if (same < 0) single.push(all);
    else single[same] = join(single[same]!, all);
  }
  const tallest = Math.max(0, ...single.map(({ height }) => height));
  return single.filter(({ height }) => height >= tallest * BACKGROUND).sort((a, b) => a.x + a.width / 2 - b.x - b.width / 2);
}

/** Where to start anew because someone has moved far, as when a camera pans. */
function moves(samples: readonly Sample[]): number[] {
  const starts: number[] = [];
  let all: SeenFace[] = [];
  let before: Sample | undefined;
  for (const sample of samples) {
    const next = sample.faces.map((face) => {
      const known = all.find((other) => overlap(face, other) > 0);
      return { face, all: known ? join(known, face) : face };
    });
    const isFar = next.some(({ face, all: { width, height } }) => (width > ROOM.width && width > face.width * FAR) || (height > ROOM.height && height > face.height * FAR));
    if (isFar && before) starts.push(Math.ceil((before.frame + sample.frame) / 2));
    // Who is not seen for a moment stays where they were.
    if (isFar) all = sample.faces;
    else all = [...next.map((one) => one.all), ...all.filter((other) => next.every(({ face }) => overlap(face, other) === 0))];
    before = sample;
  }
  return starts;
}

const toMs = (frame: number) => Math.floor((frame * 1_000) / FPS);
const share = (value: number) => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
function toFace(face: SeenFace) {
  const [x, y] = [share(face.x), share(face.y)];
  return { x, y, width: share(right(face)) - x, height: share(bottom(face)) - y };
}

/**
 * @param scores how much each frame differs from the one before, from 0 to 1
 * @param samples the faces of some frames, in order
 */
export function findShots(scores: readonly number[], samples: readonly Sample[], frames: number, durationMs: number): SeenShot[] {
  const sure = sureCuts(scores);
  const cuts = [...new Set([...sure, ...hiddenCuts(scores, samples, sure)])].filter((cut) => cut < frames).sort((a, b) => a - b);
  const starts = [0, ...cuts].flatMap((start, index) => {
    const end = cuts[index] ?? frames;
    const moved = moves(samples.filter(({ frame }) => frame >= start && frame < end));
    return [{ start, isMove: false }, ...moved.map((at) => ({ start: at, isMove: true }))];
  });
  const shots: { start: number; people: SeenFace[] }[] = [];
  for (const [index, { start, isMove }] of starts.entries()) {
    const next = starts[index + 1];
    const end = next?.start ?? frames;
    const first = samples.findIndex(({ frame }) => frame >= start);
    const after = samples.findIndex(({ frame }) => frame >= end);
    // While someone moves on, the face is between two samples. Both stretches cover both.
    const people = first < 0 ? [] : peopleIn(samples.slice(isMove ? Math.max(0, first - 1) : first, after < 0 ? undefined : next?.isMove ? after + 1 : after));
    const last = shots.at(-1);
    if (last && people.length === 0 && end - start < GLIMPSE_FRAMES) continue;
    const isSame = !isMove && last?.people.length === people.length && people.every((person, i) => overlap(person, last.people[i]!) >= SAME_PLACE);
    if (last && isSame) last.people = last.people.map((person, i) => join(person, people[i]!));
    else shots.push({ start, people });
  }
  return shots.slice(0, MAX_SHOTS).map(({ start, people }, index, all) => ({
    startMs: toMs(start),
    endMs: index + 1 < all.length ? toMs(all[index + 1]!.start) : durationMs,
    faces: people.slice(0, MAX_FACES).map(toFace),
  }));
}
