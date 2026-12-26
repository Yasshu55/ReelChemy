import { type EdlOperation, EdlOperationSchema, type EdlPatchResponse, MAX_GENERATED, type Scene, type SceneElement } from "@reelchemy/edl";
import { z } from "zod";

/*
 * What a proposal holds (SPEC.md §6.7): ideas that the user accepts or skips
 * one by one. A scene names an earlier one as "group:g2", so changing or
 * skipping a group never breaks the others.
 */

/** For one answer, which plans about a minute. A long video has several. */
export const MAX_GROUPS = 24;
export const MAX_ANSWER_OPERATIONS = 40;
export const MAX_ANSWER_SCENES = 16;
/** Clips from a library that one answer may ask for. */
export const MAX_FOOTAGE = 6;
/** And one whole video. The library allows 50 searches an hour. */
export const MAX_VIDEO_FOOTAGE = 15;
export const MAX_PLAN_GROUPS = 150;
export const MAX_REASON_LENGTH = 200;

export const GroupKindSchema = z.enum(["cut", "captions", "scene"]);
export type GroupKind = z.infer<typeof GroupKindSchema>;

/**
 * What each kind of idea may do. Titles, colors and wording stay with the user.
 * A scene is replaced by removing it and adding another in one group.
 */
export const GROUP_OPERATIONS = {
  cut: ["toggle_words_deleted", "set_gap_protected"],
  captions: ["set_word_emphasis", "set_word_lettering"],
  scene: ["add_scene", "remove_scene"],
} as const satisfies Record<GroupKind, readonly EdlOperation["op"][]>;

const SummarySchema = z.string().trim().min(1).max(MAX_REASON_LENGTH);
const groupFields = {
  kind: GroupKindSchema,
  /** For the user: why this helps the video. */
  reason: z.string().trim().min(1).max(MAX_REASON_LENGTH),
  /** Not selected in the review until the user says so. */
  uncertain: z.boolean(),
  operations: z.array(EdlOperationSchema).min(1).max(MAX_ANSWER_OPERATIONS),
};

function checkGroup(group: { kind: GroupKind; operations: EdlOperation[] }, ctx: z.RefinementCtx): void {
  const allowed: readonly string[] = GROUP_OPERATIONS[group.kind];
  group.operations.forEach(({ op }, index) => {
    if (allowed.includes(op)) return;
    const message = `a ${group.kind} group may only use ${allowed.join(", ")}`;
    ctx.addIssue({ code: "custom", path: ["operations", index, "op"], message });
  });
  if (group.operations.filter(({ op }) => op === "add_scene").length > 1) {
    ctx.addIssue({ code: "custom", path: ["operations"], message: "one group adds at most one scene" });
  }
}

/** One idea as a model answers it. `needs` counts the groups from 0. */
export const GroupAnswerSchema = z
  .strictObject({ ...groupFields, needs: z.array(z.int().min(0)).max(MAX_GROUPS) })
  .superRefine(checkGroup);
/** The groups are read one by one, so a broken one does not spoil the rest. */
export const PlanAnswerSchema = z.object({ summary: SummarySchema, groups: z.array(z.unknown()).max(MAX_GROUPS) });

export const GroupSchema = z
  .strictObject({ id: z.string().regex(/^g\d+$/), ...groupFields, needs: z.array(z.string()) })
  .superRefine(checkGroup);
/** A clip that a scene shows and that still has to be found in a library. */
export const FootageSchema = z.strictObject({
  /** The scene already names the clip by this ID. */
  assetId: z.uuid(),
  search: z.string().trim().min(2).max(80),
  /** A certain person, place or thing, and not just any. */
  named: z.boolean(),
});
export type Footage = z.infer<typeof FootageSchema>;
/** A graphic that a scene shows and that a model still has to write. */
export const GraphicSchema = z.strictObject({
  /** The scene already names its film by this ID. */
  assetId: z.uuid(),
  shows: z.string().trim().min(10).max(400),
});
export type Graphic = z.infer<typeof GraphicSchema>;

export const PlanSchema = z.strictObject({
  summary: SummarySchema,
  groups: z.array(GroupSchema).min(1).max(MAX_PLAN_GROUPS),
  footage: z.array(FootageSchema).max(MAX_VIDEO_FOOTAGE).optional(),
  graphics: z.array(GraphicSchema).max(MAX_GENERATED).optional(),
  /** Ideas of the model that could not be shown and were left out. */
  dropped: z.int().min(0),
});
export type Group = z.infer<typeof GroupSchema>;
export type Plan = z.infer<typeof PlanSchema>;

/** The scene that a group adds, or undefined. */
export function sceneOf({ operations }: Pick<Group, "operations">): Omit<Scene, "id"> | undefined {
  return operations.flatMap((operation) => (operation.op === "add_scene" ? [operation.scene] : []))[0];
}

/** One patch from the accepted groups, with their positions in the whole plan. */
export function toPatch(
  { summary, groups }: Pick<Plan, "summary" | "groups">,
  accepted: ReadonlySet<string>,
): { patch: EdlPatchResponse; operationIndexes: number[] } {
  const all = groups.flatMap((group) => group.operations.map((operation) => ({ group, operation })));
  const added = new Map(all.flatMap(({ group, operation }, i) => (operation.op === "add_scene" ? [[group.id, i]] : [])));
  const chosen = all.flatMap((item, index) => (accepted.has(item.group.id) ? [{ ...item, index }] : []));
  return {
    patch: {
      summary,
      operations: chosen.map(({ operation }): EdlOperation => {
        if (operation.op !== "add_scene") return operation;
        const { returnsTo } = operation.scene;
        if (!returnsTo?.startsWith("group:")) return operation;
        const target = added.get(returnsTo.slice("group:".length));
        return { ...operation, scene: { ...operation.scene, returnsTo: target === undefined ? null : `op:${target}` } };
      }),
    },
    operationIndexes: chosen.map(({ index }) => index),
  };
}

/** The ideas that are chosen before the user has decided anything: all but the doubtful ones. */
export function firstChoice(groups: readonly Pick<Group, "id" | "uncertain" | "needs">[]): Set<string> {
  const chosen = new Set<string>();
  // An idea comes after those it needs.
  for (const { id, uncertain, needs } of groups) {
    if (!uncertain && needs.every((need) => chosen.has(need))) chosen.add(id);
  }
  return chosen;
}

/** Adds an idea to the chosen ones, with all that it needs. */
export function withNeeds(groups: readonly Pick<Group, "id" | "needs">[], chosen: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(chosen);
  const add = (one: string) => {
    if (next.has(one)) return;
    next.add(one);
    groups.find((group) => group.id === one)?.needs.forEach(add);
  };
  add(id);
  return next;
}

/** The group that holds an operation, counted in the whole plan. */
export function groupAt(groups: readonly Group[], operationIndex: number | null): Group | undefined {
  if (operationIndex === null) return undefined;
  return groups.flatMap((group) => group.operations.map(() => group))[operationIndex];
}

/** Changes that need no model. */
export type SceneChange =
  | { change: "speaker_only" }
  | { change: "speaker_corner" }
  | { change: "swap_asset"; assetId: string };

/** Whether another picture can take the place of what this element shows. */
export const isSwappable = (element: SceneElement) =>
  element.kind === "asset" || element.kind === "paper_stack" || element.kind === "clip" || (element.kind === "evidence" && element.pictures.length === 1);

/** Whether a scene can go next to a small picture of the speaker. Some elements have a layout of their own. */
export const fitsCorner = ({ elements }: Pick<Scene, "elements">) =>
  elements.length > 0 && elements.every(({ kind }) => kind !== "card" && kind !== "giant" && kind !== "chapter");

/** Several clips can share the picture. If one of them cannot be had, the others take its place. */
export function keepClips(group: Group, isThere: (assetId: string) => boolean): Group {
  const scene = sceneOf(group);
  if (!scene || scene.layout !== "cover") return group;
  const kept = scene.elements.flatMap((element, index) => (element.kind === "clip" && !isThere(element.assetId) ? [] : [index]));
  if (kept.length === 0 || kept.length === scene.elements.length) return group;
  const elements = kept.map((index) => scene.elements[index]!);
  const reveals = scene.reveals.flatMap((reveal) => (kept.includes(reveal.element) ? [{ ...reveal, element: kept.indexOf(reveal.element) }] : []));
  return withScene(group, { ...scene, elements, reveals });
}

/** Puts the film of a generated graphic into its scene, or without one what stands in for it. */
export function settleGraphic(group: Group, assetId: string, timing: string | null): Group {
  const scene = sceneOf(group);
  const elements = scene?.elements.map((element): SceneElement =>
    element.kind !== "generated" || element.assetId !== assetId ? element : timing === null ? element.instead : { ...element, timing },
  );
  return scene && elements ? withScene(group, { ...scene, elements }) : group;
}

const withScene = (group: Group, scene: Omit<Scene, "id">): Group => ({
  ...group,
  operations: group.operations.map((operation) => (operation.op === "add_scene" ? { ...operation, scene } : operation)),
});

/** The group with its scene changed, or null if this scene cannot be changed so. */
export function changeScene(group: Group, change: SceneChange): Group | null {
  const scene = sceneOf(group);
  if (!scene) return null;
  let next: Omit<Scene, "id">;
  if (change.change === "speaker_only") {
    const { transition: _, ...rest } = scene;
    next = { ...rest, layout: "speaker", heading: null, elements: [], reveals: [], returnsTo: null };
  } else if (change.change === "speaker_corner") {
    if (!fitsCorner(scene)) return null;
    const elements = scene.elements.map((element): SceneElement => {
      if (element.kind !== "clip") return element;
      const { labelWordIds: _, ...clip } = element;
      return { ...clip, treatment: "photo" };
    });
    next = { ...scene, layout: "corner", elements };
  } else {
    const slot = scene.elements.findIndex(isSwappable);
    const before = scene.elements[slot];
    if (!before) return null;
    const { assetId } = change;
    const element: SceneElement =
      before.kind === "clip"
        ? { ...before, assetId }
        : before.kind === "evidence"
          ? { ...before, pictures: [{ assetId, mark: null }] }
          : { kind: "asset", version: 1, assetId, treatment: before.kind === "asset" ? before.treatment : "stack" };
    // The mark of another picture means nothing on this one.
    const reveals = scene.reveals.filter((reveal) => reveal.element !== slot || reveal.part === 0);
    next = { ...scene, elements: scene.elements.with(slot, element), reveals };
  }
  return withScene(group, next);
}
