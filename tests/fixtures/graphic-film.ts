// A film of a drawing with a known picture, made by the real worker for one
// scene, as the automatic edit has it made.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { type Analysis, applyPatch, type EdlV1, generatedPlans, sceneStatus } from "../../packages/edl/src/index.ts";
import { filmBox, graphicLook } from "../../packages/remotion/src/scenes/film-box.ts";
import { stageOf } from "../../packages/remotion/src/scenes/stage.ts";
import type { WorkerEnv } from "../../workers/media-worker/src/env.ts";
import { drawGraphic } from "../../workers/media-worker/src/graphic/job.ts";

/** How far the bar reaches in a frame of the scene, as a share of the width. */
export const BAR = (frame: number, duration: number) => 0.2 + (0.8 * frame) / duration;

const SOURCE = `
import { useCurrentFrame } from "remotion";
export default function Drawing({ width, height, durationInFrames }) {
  const frame = useCurrentFrame();
  return <svg width={width} height={height}>
    <rect width={width * (0.2 + (0.8 * frame) / durationInFrames)} height={height * 0.2} fill="#0000ff" />
    <rect y={height * 0.4} width={width} height={height * 0.2} fill="#ff0000" opacity={0.5} />
  </svg>;
}`;

/** The edit with one scene that shows the film. */
export function withDrawing(edl: EdlV1, { assetId, firstWordId, lastWordId }: { assetId: string; firstWordId: string; lastWordId: string }, analysis: Analysis): EdlV1 {
  const result = applyPatch(edl, { summary: "x", operations: [{ op: "add_scene", scene: sceneWith(assetId, firstWordId, lastWordId, "") }] }, analysis, "drawing", { assetIds: [assetId] });
  if (!result.ok) throw new Error(result.error.message);
  const { timing } = generatedPlans(result.edl)[0]!;
  return { ...result.edl, scenes: result.edl.scenes!.map((scene) => ({ ...scene, elements: scene.elements.map((element) => (element.kind === "generated" ? { ...element, timing } : element)) })) };
}
export const sceneWith = (assetId: string, firstWordId: string, lastWordId: string, timing: string) => ({
  firstWordId, lastWordId, purpose: "Draw it", layout: "graphic" as const, framing: { move: "hold" as const, wordId: null }, heading: null, reveals: [], returnsTo: null,
  elements: [{ kind: "generated" as const, version: 1 as const, assetId, wordIds: [...new Set([firstWordId, lastWordId])], timing, instead: { kind: "paper_stack" as const, version: 1 as const } }],
});

export async function filmFor(env: WorkerEnv, edl: EdlV1, folder: string) {
  await mkdir(folder, { recursive: true });
  const [plan] = generatedPlans(edl);
  if (!plan) throw new Error("no graphic in this edit");
  const graphic = { ...graphicLook(edl, plan.scene.layout), durationInFrames: plan.durationInFrames, words: plan.words };
  const result = await drawGraphic(env, { source: SOURCE, graphic, wantsFilm: true }, folder, new AbortController().signal);
  if (!result.ok || !result.film) throw new Error(JSON.stringify(result).slice(0, 500));
  const status = sceneStatus(edl).get(plan.scene.id);
  if (!status?.active) throw new Error("the scene does not play");
  const { startFrame, endFrame } = status;
  return { ...result.film, bytes: await readFile(path.join(folder, "graphic.webm")), place: { ...filmBox(stageOf(edl.meta, edl.style).layouts[plan.scene.layout].graphic), startFrame, endFrame } };
}
