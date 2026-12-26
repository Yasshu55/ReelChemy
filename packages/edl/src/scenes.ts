import { extractFacts } from "./facts.ts";
import { drawnEdit } from "./generated.ts";
import { assetIdsOf, builtIn, type EdlV1, type Fact, type Scene, type SceneElement, sceneFactIds, sceneWordIds } from "./schema.ts";
import { buildSchedule, placeWords } from "./timeline.ts";

/*
 * Where each scene plays and whether it still holds (SPEC.md §4). A scene
 * names words, never times. If a word it needs is gone, or its figures are no
 * longer what the speaker says, it draws nothing. It stays in the document, so
 * undoing the change brings it back.
 */

type Comparison = Extract<SceneElement, { kind: "comparison" }>;
type ResultOperation = NonNullable<Comparison["result"]>["operation"];

export type ComparisonProblem =
  | "unknown_fact"
  /** A figure has no unit, or not the unit of the others. */
  | "different_units"
  /** "per batch" and "per week". */
  | "different_things"
  /** Bars start at zero. */
  | "negative_value"
  | "division_by_zero"
  /** The speaker gives another result than the figures do. */
  | "wrong_result";

export type ComparisonReading =
  | { ok: true; bars: Fact[]; unit: string; result: number | null }
  | { ok: false; problem: ComparisonProblem };

function calculate(values: readonly number[], operation: ResultOperation): number {
  const first = values[0] ?? 0;
  const last = values.at(-1) ?? 0;
  if (operation === "sum") return values.reduce((sum, value) => sum + value, 0);
  return operation === "difference" ? first - last : first / last;
}

/** Hides the noise of binary fractions, as in 0.1 + 0.2. */
const isSame = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** Checks the figures of a comparison and works out its result. */
export function readComparison(element: Comparison, facts: readonly Fact[]): ComparisonReading {
  const fail = (problem: ComparisonProblem): ComparisonReading => ({ ok: false, problem });
  const find = (id: string) => facts.find((fact) => fact.id === id);
  const bars = element.factIds.flatMap((id) => find(id) ?? []);
  if (bars.length < element.factIds.length) return fail("unknown_fact");

  const unit = bars[0]?.unit ?? null;
  if (unit === null || bars.some((bar) => bar.unit !== unit)) return fail("different_units");
  const things = new Set(bars.flatMap(({ per }) => per ?? []));
  if (things.size > 1) return fail("different_things");
  if (bars.some(({ value }) => value < 0)) return fail("negative_value");
  if (!element.result) return { ok: true, bars, unit, result: null };

  const { operation, factId } = element.result;
  const values = bars.map(({ value }) => value);
  if (operation === "ratio" && values.at(-1) === 0) return fail("division_by_zero");
  const result = Number(calculate(values, operation).toPrecision(12));
  if (factId !== null) {
    const spoken = find(factId);
    if (!spoken) return fail("unknown_fact");
    if (operation === "ratio") {
      // "four times", which is a unit of its own.
      if (spoken.unit !== null && spoken.unit !== "time") return fail("different_units");
    } else {
      if (spoken.unit !== unit) return fail("different_units");
      if (spoken.per !== null && things.size === 1 && !things.has(spoken.per)) return fail("different_things");
    }
    if (!isSame(spoken.value, result)) return fail("wrong_result");
  }
  return { ok: true, bars, unit, result };
}

export type SceneStatus =
  | {
      active: true;
      /** Output frames. `endFrame` is exclusive. */
      startFrame: number;
      endFrame: number;
      /** Where the move of the picture starts. */
      framingFrame: number;
      /** When each part of `scene.reveals` appears, in the same order. */
      revealFrames: number[];
    }
  | {
      active: false;
      reason: "word_removed" | "figure_changed" | "not_a_share" | ComparisonProblem;
      /** The word or fact at fault, for the message in the editor. */
      reference: string | null;
    };

/** The files that the edit really uses, with the first scene of each. The music belongs to no scene. */
export function usedAssets(edl: EdlV1): { assetId: string; sceneId: string | null }[] {
  const status = sceneStatus(edl);
  const used = new Map<string, string | null>();
  for (const { id, elements } of drawnEdit(edl).scenes ?? []) {
    if (!status.get(id)?.active) continue;
    for (const element of elements) {
      // Next to a film that fits, what stands in for it is not needed.
      for (const assetId of element.kind === "generated" ? [element.assetId] : assetIdsOf(element)) if (!used.has(assetId)) used.set(assetId, id);
    }
  }
  if (edl.music) used.set(edl.music.assetId, null);
  return [...used].map(([assetId, sceneId]) => ({ assetId, sceneId }));
}

/** The state of every scene, by its ID. */
export function sceneStatus(
  edl: Pick<EdlV1, "keepSegments" | "words" | "facts" | "scenes">,
): Map<string, SceneStatus> {
  if (!edl.scenes?.length) return new Map();
  const placed = placeWords(edl);
  const order = new Map(placed.map(({ word }, index) => [word.id, index]));
  const frameOf = (id: string) => placed[order.get(id) ?? -1]?.startFrame ?? 0;
  const { durationInFrames } = buildSchedule(edl.keepSegments);
  const stored = new Map(edl.facts?.map((fact) => [fact.id, fact]));
  const spoken = new Map(extractFacts(placed.map(({ word }) => word)).map((fact) => [fact.id, fact]));

  const statusOf = (scene: Scene): SceneStatus => {
    const inactive = (reason: Extract<SceneStatus, { active: false }>["reason"], reference: string | null = null) =>
      ({ active: false, reason, reference }) as const;

    const factIds = sceneFactIds(scene);
    const used = [...sceneWordIds(scene), ...factIds.flatMap((id) => stored.get(id)?.wordIds ?? [])];
    const missing = used.find((id) => !order.has(id));
    if (missing !== undefined) return inactive("word_removed", missing);

    for (const id of factIds) {
      const before = stored.get(id);
      const now = spoken.get(id);
      if (!before) return inactive("unknown_fact", id);
      const isOtherThing = now?.per && before.per && now.per !== before.per;
      if (now?.value !== before.value || now.unit !== before.unit || isOtherThing) {
        return inactive("figure_changed", id);
      }
    }
    for (const element of scene.elements.map(builtIn)) {
      if (element.kind === "figure" && element.grid) {
        const fact = stored.get(element.factId);
        // A hundred squares can show nothing else.
        if (fact?.unit !== "percent" || fact.value < 0 || fact.value > 100) return inactive("not_a_share", element.factId);
      }
      if (element.kind !== "comparison") continue;
      const reading = readComparison(element, [...stored.values()]);
      if (!reading.ok) return inactive(reading.problem);
    }

    const startFrame = frameOf(scene.firstWordId);
    const next = placed[(order.get(scene.lastWordId) ?? 0) + 1];
    return {
      active: true,
      startFrame,
      endFrame: next?.startFrame ?? durationInFrames,
      framingFrame: scene.framing.wordId === null ? startFrame : frameOf(scene.framing.wordId),
      revealFrames: scene.reveals.map(({ wordId }) => frameOf(wordId)),
    };
  };
  return new Map(edl.scenes.map((scene) => [scene.id, statusOf(scene)]));
}
