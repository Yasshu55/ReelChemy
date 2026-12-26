import { applyPatch, FPS, placeWords, type Analysis, type EdlOperation, type EdlV1 } from "@reelchemy/edl";

/** A speech-timed first cut for installations without an editorial model. */
export function noirScenes(edl: EdlV1, analysis: Analysis, requestId: string): EdlV1 {
  const words = placeWords(edl);
  const operations: EdlOperation[] = [];
  // Mix the persisted ingest ID with the spoken timing for fresh, retry-safe pacing.
  let seed = 2166136261;
  for (const letter of requestId) seed = Math.imul(seed ^ letter.charCodeAt(0), 16777619);
  let nextFrame = 0;
  let previousKind: "phrase" | "giant" | null = null;
  for (let i = 0; i < words.length; i++) {
    const first = words[i]!;
    if (first.startFrame < nextFrame) continue;
    const passage = [first];
    for (const word of words.slice(i + 1, i + 9)) {
      const last = passage.at(-1)!;
      if (word.startFrame - last.endFrame > FPS / 2 || word.rangeIndex !== first.rangeIndex) break;
      if (last.endFrame - first.startFrame >= FPS && /[.!?।]$/u.test(last.word.text)) break;
      passage.push(word);
    }
    const last = passage.at(-1)!;
    if (last.endFrame - first.startFrame < FPS) continue;
    const candidates = passage.filter(({ word }) => !word.isFiller && /[\p{L}\p{N}]/u.test(word.text));
    const strongest = candidates.sort((a, b) => (b.endFrame - b.startFrame) - (a.endFrame - a.startFrame))[0];
    if (!strongest) continue;
    const keyword = strongest.word.id;
    seed = Math.imul(seed ^ strongest.startFrame, 16777619);
    const variation = seed >>> 0;
    const phrase: boolean = passage.length >= 3 && (previousKind === "giant" || (previousKind === null && variation % 3 === 0));
    previousKind = phrase ? "phrase" : "giant";
    operations.push({ op: "add_scene", scene: {
      purpose: "Emphasize the spoken phrase", layout: phrase ? "split" : "speaker",
      firstWordId: first.word.id, lastWordId: last.word.id,
      framing: { move: "hold", wordId: null }, heading: null, reveals: [], returnsTo: null,
      elements: [phrase
        ? { kind: "phrase", version: 1, wordIds: passage.map(({ word }) => word.id), bigWordIds: [keyword] }
        : { kind: "giant", version: 1, wordIds: [keyword] }],
    } });
    nextFrame = last.endFrame + (2 + variation % 3) * FPS + (strongest.endFrame - strongest.startFrame);
  }
  if (operations.length === 0) return edl;
  const batch = applyPatch(edl, { summary: "Style the spoken phrases", operations }, analysis, requestId, { requestedBy: "director" });
  if (batch.ok) return batch.edl;
  // Validate each scene independently: an unsuitable phrase leaves that passage clear.
  return operations.reduce((current, operation, index) => {
    const result = applyPatch(current, { summary: "Style the spoken phrase", operations: [operation] }, analysis, requestId + "_" + index, { requestedBy: "director" });
    return result.ok ? result.edl : current;
  }, edl);
}
