import { z } from "zod";
import { mentionsNumber } from "./facts.ts";
import { FORMATS, VIDEO_FORMATS } from "./format.ts";
import { STYLE_ID, STYLE_LAYOUTS, StyleSchema } from "./style.ts";

/*
 * Contracts from SPEC.md §4. Absolute times are integer milliseconds on the
 * source clock. Intervals are half-open: [startMs, endMs).
 */

export const MAX_SOURCE_DURATION_MS = 300_000;
export const MIN_SILENCE_THRESHOLD_MS = 150;
export const MAX_SILENCE_THRESHOLD_MS = 1_500;
export const DEFAULT_PADDING_MS = 60;
export const MAX_WORD_LENGTH = 64;
/** Bounds the ID lists in one operation. Five minutes of speech are about 1,000 words. */
export const MAX_WORD_IDS = 2_000;

export const CaptionPresetSchema = z.enum([
  "bold-pop",
  "highlight-box",
  "minimal-clean",
  "signature",
]);
/**
 * Sound effects were removed on 2026-12-26. Old documents still hold them, so
 * they parse exactly as they were. Nothing plays them, and nothing adds one.
 */
export const SfxTypeSchema = z.enum(["whoosh", "pop", "ding", "thud", "pen", "paper", "tick", "count", "rise"]);
export const EmphasisSchema = z.enum(["none", "accent", "hook"]);
export const LetteringSchema = z.enum(["sans", "script"]);
export const UserFieldSchema = z.enum(["text", "deleted", "emphasis", "lettering"]);
export const TimingSchema = z.enum(["measured", "interpolated"]);

const IdSchema = z.string().trim().min(1);
const StartMsSchema = z.number().int().nonnegative();
const EndMsSchema = z.number().int().positive();
const ConfidenceSchema = z.number().min(0).max(1).nullable();
const HexColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const WordTextSchema = z.string().trim().min(1).max(MAX_WORD_LENGTH);
const SilenceThresholdSchema = z
  .number()
  .int()
  .min(MIN_SILENCE_THRESHOLD_MS)
  .max(MAX_SILENCE_THRESHOLD_MS);

interface Interval {
  startMs: number;
  endMs: number;
}

function hasPositiveLength(interval: Interval): boolean {
  return interval.endMs > interval.startMs;
}
const positiveLength = {
  path: ["endMs"],
  error: "endMs must be greater than startMs",
};

const isUnique = (values: readonly string[]) => new Set(values).size === values.length;

const WordIdsSchema = z
  .array(IdSchema)
  .min(1)
  .max(MAX_WORD_IDS)
  .refine(isUnique, { error: "word ids must be unique" });

/** Reports each index whose value already appeared earlier in the list. */
function duplicateIndexes(values: readonly string[]): number[] {
  const seen = new Set<string>();
  const duplicates: number[] = [];
  values.forEach((value, index) => {
    if (seen.has(value)) duplicates.push(index);
    seen.add(value);
  });
  return duplicates;
}

/** Reports each index that starts before the previous interval ends. */
function overlapIndexes(intervals: readonly Interval[]): number[] {
  return intervals.flatMap((current, index) => {
    const previous = intervals[index - 1];
    return previous && current.startMs < previous.endMs ? [index] : [];
  });
}

/* --------------------------------- People --------------------------------- */

const ShareSchema = z.number().min(0).max(100);
/** Everywhere a face is during its shot, in percent of the picture. */
export const FaceSchema = z.strictObject({ x: ShareSchema, y: ShareSchema, width: ShareSchema, height: ShareSchema });
export const MAX_FACES = 8;
export const MAX_SHOTS = 600;

const shotFields = { startMs: StartMsSchema, endMs: EndMsSchema, /** From left to right. */ faces: z.array(FaceSchema).max(MAX_FACES) };
/** What the worker saw between two cuts of the camera. */
export const SeenShotSchema = z.strictObject(shotFields).refine(hasPositiveLength, positiveLength);
export const SeenShotsSchema = z.array(SeenShotSchema).max(MAX_SHOTS).refine((shots) => overlapIndexes(shots).length === 0, { error: "shots overlap" });

/** Who is shown: everybody, the whole picture, or one person, counted from the left. */
export const ShowSchema = z.union([z.enum(["all", "whole"]), z.int().min(0).max(MAX_FACES - 1)]);
export const ViewSchema = z
  .strictObject({ id: IdSchema, ...shotFields, show: ShowSchema })
  .refine(hasPositiveLength, positiveLength)
  .refine(({ show, faces }) => typeof show !== "number" || show < faces.length, { path: ["show"], error: "nobody is there" });

/* ------------------------------ EDL document ------------------------------ */

export const WordTokenSchema = z
  .strictObject({
    id: IdSchema,
    text: WordTextSchema,
    startMs: StartMsSchema,
    endMs: EndMsSchema,
    confidence: ConfidenceSchema,
    timing: TimingSchema,
    isFiller: z.boolean().default(false),
    deleted: z.boolean().default(false),
    emphasis: EmphasisSchema.default("none"),
    lettering: LetteringSchema.optional(),
    /** What the user chose. A proposal may not change it. */
    userSet: z.array(UserFieldSchema).min(1).refine(isUnique, { error: "repeated field" }).optional(),
  })
  .refine(hasPositiveLength, positiveLength);

export const KeepSegmentSchema = z
  .strictObject({
    id: IdSchema,
    startMs: StartMsSchema,
    endMs: EndMsSchema,
  })
  .refine(hasPositiveLength, positiveLength);

/*
 * Field rules without defaults. Zod fills defaults even inside optional
 * fields, so partial updates must be built from these. Otherwise a color
 * change would also reset the preset and size.
 */
const captionStyleFields = {
  preset: CaptionPresetSchema,
  positionY: z.number().min(15).max(85),
  fontSize: z.number().int().min(36).max(96),
  wordsPerLine: z.number().int().min(1).max(5),
  textColor: HexColorSchema,
  highlightColor: HexColorSchema,
  uppercase: z.boolean(),
};

const titleOverlayFields = {
  text: z.string().trim().min(1).max(80),
  anchorWordId: IdSchema,
  durationMs: z.number().int().min(500).max(6_000),
  position: z.enum(["top", "center"]),
  scale: z.number().min(0.6).max(1.8),
};

export const CaptionStyleSchema = z.strictObject({
  preset: captionStyleFields.preset.default("bold-pop"),
  positionY: captionStyleFields.positionY.default(72),
  fontSize: captionStyleFields.fontSize.default(62),
  wordsPerLine: captionStyleFields.wordsPerLine.default(3),
  textColor: captionStyleFields.textColor.default("#FFFFFF"),
  highlightColor: captionStyleFields.highlightColor.default("#FACC15"),
  uppercase: captionStyleFields.uppercase.default(true),
});

export const TitleOverlaySchema = z.strictObject({
  id: IdSchema,
  text: titleOverlayFields.text,
  anchorWordId: titleOverlayFields.anchorWordId,
  durationMs: titleOverlayFields.durationMs.default(2_200),
  position: titleOverlayFields.position.default("top"),
  scale: titleOverlayFields.scale.default(1),
});

export const SfxCueSchema = z.strictObject({
  id: IdSchema,
  type: SfxTypeSchema,
  anchorWordId: IdSchema,
  volume: z.number().min(0.1).max(1).default(0.6),
});

/* ---------------------------- Facts and scenes ---------------------------- */

const UnitSchema = z.string().trim().min(1).max(24).nullable();

/** A figure the speaker gives. Only `extractFacts` makes one. */
export const FactSchema = z
  .strictObject({
    /** "fact_" and the first of its words. */
    id: IdSchema,
    value: z.number(),
    unit: UnitSchema,
    /** "batch" in "forty minutes per batch". */
    per: UnitSchema,
    wordIds: WordIdsSchema,
  })
  .refine(({ id, wordIds }) => id === `fact_${wordIds[0]}`, { path: ["id"], error: "id must name the first word" });

const elementVersion = z.literal(1);
const PhraseSchema = WordIdsSchema.max(6);
const percent = z.number().int().min(0).max(100);
/** A part of a picture, in percent of its size. */
export const RegionSchema = z
  .strictObject({ x: percent, y: percent, width: percent.min(1), height: percent.min(1) })
  .refine(({ x, y, width, height }) => x + width <= 100 && y + height <= 100, { error: "a region lies inside its picture" });

/** The small pictures that the app can draw. */
export const ICONS = [
  "person", "people", "head", "heart", "eye", "ear", "speech", "idea", "question", "warning", "check", "cross",
  "clock", "calendar", "money", "chart", "target", "star", "book", "phone", "computer", "work", "home", "lock", "world", "fire",
] as const;
/** The way a line goes. It shows a direction and no figures. */
export const LINE_SHAPES = ["rising", "falling", "flat", "peak", "dip", "late"] as const;
const LineShapeSchema = z.enum(LINE_SHAPES);
/** What a speaker counts. The app counts the chapters itself. */
export const CHAPTER_UNITS = ["step", "part", "tip", "reason", "rule", "skill", "mistake", "question", "lesson", "myth"] as const;
/** How a scene can begin. Without one of these the layouts glide into each other. */
export const TRANSITIONS = ["cut", "fade", "slide", "zoom"] as const;
const TransitionSchema = z.enum(TRANSITIONS);
/** Clips that share the picture in the layout cover. */
export const MAX_FULL_CLIPS = 3;

/** What the app itself can draw. */
export const BuiltInElementSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("asset"),
    version: elementVersion,
    assetId: z.uuid(),
    treatment: z.enum(["card", "stack"]),
  }),
  z.strictObject({ kind: z.literal("paper_stack"), version: elementVersion }),
  z.strictObject({
    kind: z.literal("comparison"),
    version: elementVersion,
    factIds: z.array(IdSchema).min(2).max(4).refine(isUnique, { error: "fact ids must be unique" }),
    /** Computed from the facts. `factId` is the same result as the speaker says it. */
    result: z
      .strictObject({
        operation: z.enum(["difference", "sum", "ratio"]),
        factId: IdSchema.nullable(),
      })
      .nullable(),
  }),
  z.strictObject({
    kind: z.literal("takeaway"),
    version: elementVersion,
    wordIds: PhraseSchema,
  }),
  z.strictObject({
    /** Pictures that prove what is said. The newest one is large. */
    kind: z.literal("evidence"),
    version: elementVersion,
    pictures: z
      .array(
        z.strictObject({
          assetId: z.uuid(),
          mark: z.strictObject({ region: RegionSchema, as: z.enum(["circle", "highlight"]) }).nullable(),
        }),
      )
      .min(1)
      .max(4)
      .refine((pictures) => isUnique(pictures.map(({ assetId }) => assetId)), { error: "pictures must be unique" }),
  }),
  z.strictObject({
    /** One spoken figure that counts up. */
    kind: z.literal("figure"),
    version: elementVersion,
    factId: IdSchema,
    /** A percentage as filled squares out of a hundred. */
    grid: z.boolean(),
    labelWordIds: PhraseSchema.nullable(),
  }),
  z.strictObject({
    /** Rows of spoken words. Each fills when it is said, unless a reveal says otherwise. */
    kind: z.literal("list"),
    version: elementVersion,
    style: z.enum(["bullets", "numbers"]),
    rows: z.array(z.strictObject({ wordIds: PhraseSchema, struck: z.boolean() })).min(2).max(6),
  }),
  z.strictObject({
    /** A name or a call to action, below the caption. */
    kind: z.literal("card"),
    version: elementVersion,
    role: z.enum(["name", "action"]),
    wordIds: PhraseSchema,
    detailWordIds: PhraseSchema.nullable(),
  }),
  z.strictObject({
    /** Footage or a photo that illustrates a line. It proves nothing. */
    kind: z.literal("clip"),
    version: elementVersion,
    assetId: z.uuid(),
    treatment: z.enum(["photo", "full"]),
    /** Written on a full clip. Missing in older documents. */
    labelWordIds: PhraseSchema.max(4).nullable().optional(),
  }),
  z.strictObject({
    /** One line of thought, set small and large. Every word comes as it is said. */
    kind: z.literal("phrase"),
    version: elementVersion,
    wordIds: WordIdsSchema.min(3).max(12),
    bigWordIds: WordIdsSchema.max(4),
  }),
  z.strictObject({
    /** Two things next to each other that the speaker sets against each other. */
    kind: z.literal("contrast"),
    version: elementVersion,
    rows: z.array(z.strictObject({ wordIds: PhraseSchema, line: LineShapeSchema.nullable(), rejected: z.boolean() })).length(2),
  }),
  z.strictObject({
    /** Things that lead to each other, joined by arrows. */
    kind: z.literal("steps"),
    version: elementVersion,
    form: z.enum(["chain", "loop", "climb"]),
    rows: z.array(z.strictObject({ wordIds: PhraseSchema })).min(2).max(5),
  }),
  z.strictObject({
    /** How something goes over time, as a line without figures. */
    kind: z.literal("curve"),
    version: elementVersion,
    shape: LineShapeSchema,
    rows: z.array(z.strictObject({ wordIds: PhraseSchema, at: z.enum(["start", "middle", "end"]) })).min(1).max(3),
  }),
  z.strictObject({
    kind: z.literal("icons"),
    version: elementVersion,
    rows: z.array(z.strictObject({ wordIds: PhraseSchema, icon: z.enum(ICONS) })).min(1).max(4),
  }),
  z.strictObject({
    /** What people say to each other, in the words of the speaker. */
    kind: z.literal("chat"),
    version: elementVersion,
    rows: z.array(z.strictObject({ wordIds: WordIdsSchema.max(16), side: z.enum(["left", "right"]) })).min(1).max(4),
  }),
  z.strictObject({
    /** A few words across the whole picture, behind the head of the speaker. */
    kind: z.literal("giant"),
    version: elementVersion,
    wordIds: WordIdsSchema.max(3),
  }),
  z.strictObject({
    /** The title of the part that begins here, alone on the page. */
    kind: z.literal("chapter"),
    version: elementVersion,
    wordIds: PhraseSchema,
    /** Null where nothing is counted, or the speaker has another language. */
    unit: z.enum(CHAPTER_UNITS).nullable(),
  }),
]);

/** Where a drawing by the model may stand. */
const GENERATED_LAYOUTS = ["split", "corner", "graphic"] as const;
/** For one whole video. */
export const MAX_GENERATED = 4;

/** Motion graphics that a model wrote, drawn before as a transparent film (SPEC.md §7.10). */
const GeneratedElementSchema = z.strictObject({
  kind: z.literal("generated"),
  version: elementVersion,
  /** The film. */
  assetId: z.uuid(),
  /** The words that it was drawn to. */
  wordIds: WordIdsSchema.max(16),
  /** What the film was made for, see generated.ts. Only the server can work it out. */
  timing: z.string().max(40),
  /** Drawn whenever the film does not fit the video, or cannot be shown. */
  instead: BuiltInElementSchema,
});
export const SceneElementSchema = z.discriminatedUnion("kind", [...BuiltInElementSchema.options, GeneratedElementSchema]);

/** What the app draws itself of an element: the element, or what stands in for a film. */
export const builtIn = (element: SceneElement): BuiltInElement => (element.kind === "generated" ? element.instead : element);

/** The phrases of an element whose parts are phrases, in order. Each comes when it is said. */
export const rowsOf = (given: SceneElement): string[][] | null => {
  const element = builtIn(given);
  return "rows" in element ? element.rows.map(({ wordIds }) => wordIds) : null;
};

/** How many parts of an element can have a reveal of their own. */
export function partsOf(given: SceneElement): number {
  const element = builtIn(given);
  if (element.kind === "comparison") return element.factIds.length + (element.result ? 1 : 0);
  // The pictures in order, then the mark of each.
  if (element.kind === "evidence") return element.pictures.length * 2;
  return rowsOf(element)?.length ?? 1;
}

/** The files that an element may draw. */
export function assetIdsOf(element: SceneElement): string[] {
  if (element.kind === "generated") return [element.assetId, ...assetIdsOf(element.instead)];
  if (element.kind === "evidence") return element.pictures.map(({ assetId }) => assetId);
  return element.kind === "asset" || element.kind === "clip" ? [element.assetId] : [];
}

/** The phrases of spoken words that an element writes. */
export function phrasesOfElement(element: SceneElement): string[][] {
  if (element.kind === "generated") return [element.wordIds, ...phrasesOfElement(element.instead)];
  if (element.kind === "takeaway" || element.kind === "phrase" || element.kind === "giant" || element.kind === "chapter") return [element.wordIds];
  if (element.kind === "figure" || element.kind === "clip") return element.labelWordIds ? [element.labelWordIds] : [];
  if (element.kind === "card") return [element.wordIds, ...(element.detailWordIds ? [element.detailWordIds] : [])];
  return rowsOf(element) ?? [];
}

/** Quotation marks would present the model's own words as someone's. */
const QUOTATION = /["“”„‟«»‹›「」『』‘‚`]|(^|[\s(])['’]/;
const HeadingSchema = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .refine((text) => !/[%٪‰\p{Sc}]/u.test(text) && !mentionsNumber(text), { error: "a heading states no figure" })
  .refine((text) => !QUOTATION.test(text), { error: "a heading quotes nobody" });

const sceneFields = {
  /** Both ends are part of the scene. */
  firstWordId: IdSchema,
  lastWordId: IdSchema,
  purpose: z.string().trim().min(1).max(120),
  layout: z.enum(STYLE_LAYOUTS),
  framing: z.strictObject({
    move: z.enum(["hold", "push_in", "punch_in"]),
    /** Where the move starts. Null means at once. */
    wordId: IdSchema.nullable(),
  }),
  heading: HeadingSchema.nullable(),
  elements: z.array(SceneElementSchema).max(4),
  reveals: z
    .array(
      z.strictObject({
        /** Position in `elements`. */
        element: z.number().int().min(0).max(3),
        part: z.number().int().min(0).max(7),
        wordId: IdSchema,
        /** Old documents only. Null in new ones, and never played. */
        sound: SfxTypeSchema.nullable(),
      }),
    )
    .max(8),
  /** An earlier scene whose object comes back. */
  returnsTo: IdSchema.nullable(),
  /** Missing in older documents, and where the usual move is right. */
  transition: TransitionSchema.optional(),
};

/** The rules that need nothing but the scene. */
function checkScene(
  scene: {
    layout: string;
    elements: z.infer<typeof SceneElementSchema>[];
    reveals: { element: number; part: number }[];
  },
  ctx: z.RefinementCtx,
): void {
  const refuse = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  const drawing = scene.elements.findIndex(({ kind }) => kind === "generated");
  if (drawing >= 0) {
    if (scene.elements.length > 1 || !(GENERATED_LAYOUTS as readonly string[]).includes(scene.layout)) {
      refuse(["elements", drawing], `a generated graphic stands alone in one of the layouts ${GENERATED_LAYOUTS.join(", ")}`);
    }
    // What stands in for it has to work in the same scene.
    return checkScene({ ...scene, elements: scene.elements.map(builtIn) }, ctx);
  }
  if (scene.layout === "speaker") {
    scene.elements.forEach(({ kind }, index) => {
      if (kind !== "takeaway" && kind !== "card" && kind !== "giant") {
        refuse(["elements", index], "the speaker layout shows only takeaways, giant words and cards");
      }
    });
  } else if (scene.elements.length === 0) {
    refuse(["elements"], "this layout needs an element");
  }
  scene.elements.forEach((element, index) => {
    if (element.kind === "card" && scene.layout !== "speaker") {
      refuse(["elements", index], "a card needs the speaker layout");
    }
    if (element.kind === "giant" && (scene.layout !== "speaker" || scene.elements.length > 1)) {
      refuse(["elements", index], "giant words stand alone in the speaker layout");
    }
    if (element.kind === "chapter" && (scene.layout !== "graphic" || scene.elements.length > 1)) {
      refuse(["elements", index], "a chapter stands alone in the layout graphic");
    }
    const isFull = element.kind === "clip" && element.treatment === "full";
    const most = scene.layout === "cover" ? MAX_FULL_CLIPS : scene.layout === "band" ? 1 : 0;
    if (isFull && scene.elements.length > most) {
      refuse(["elements", index], `full clips stand alone: one in the layout band, up to ${MAX_FULL_CLIPS} in the layout cover`);
    }
    if (scene.layout === "cover" && !isFull) refuse(["elements", index], "the cover layout shows only full clips");
  });
  scene.elements.forEach((element, index) => {
    if (element.kind === "phrase" && element.bigWordIds.some((id) => !element.wordIds.includes(id))) {
      refuse(["elements", index, "bigWordIds"], "the large words are part of the phrase");
    }
    if (element.kind === "curve" && duplicateIndexes(element.rows.map(({ at }) => at)).length > 0) {
      refuse(["elements", index, "rows"], "each place on a line has one label");
    }
  });
  scene.elements.forEach((element, index) => {
    if (element.kind !== "comparison" || !element.result?.factId) return;
    if (element.factIds.includes(element.result.factId)) {
      refuse(["elements", index, "result", "factId"], "a result is not one of its bars");
    }
  });
  scene.reveals.forEach(({ element: position, part }, index) => {
    const element = scene.elements[position];
    if (!element) return refuse(["reveals", index, "element"], "unknown element");
    const isMissing = element.kind === "evidence" && part >= element.pictures.length && !element.pictures[part - element.pictures.length]?.mark;
    if (part >= partsOf(element) || isMissing) refuse(["reveals", index, "part"], "unknown part");
  });
  for (const index of duplicateIndexes(scene.reveals.map(({ element, part }) => `${element}.${part}`))) {
    refuse(["reveals", index], "this part already has a reveal");
  }
}

export const SceneSchema = z.strictObject({ id: IdSchema, ...sceneFields }).superRefine(checkScene);

/* ------------------------------ The document ------------------------------ */

/** One piece of music of the user, under the speech (SPEC.md §7.9). */
export const MusicSchema = z.strictObject({
  assetId: z.uuid(),
  /** 1 is as loud as the worker made the file, which is quieter than a voice. */
  volume: z.number().min(0.05).max(1),
  /** The share of the volume that goes away while words are spoken. */
  duck: z.number().min(0).max(1),
});
export const DEFAULT_MUSIC = { volume: 0.6, duck: 0.7 } as const;

const FocusPointSchema = z.strictObject({
  x: z.number().int().min(0).max(100),
  y: z.number().int().min(0).max(100),
});
export const MAX_SCENES = 80;
export const MAX_OPERATIONS = 200;

/** The words that a scene uses itself, without those of its facts. */
export function sceneWordIds(scene: Omit<Scene, "id">): string[] {
  return [
    scene.firstWordId,
    scene.lastWordId,
    ...(scene.framing.wordId === null ? [] : [scene.framing.wordId]),
    ...scene.reveals.map(({ wordId }) => wordId),
    ...scene.elements.flatMap((element) => phrasesOfElement(element).flat()),
  ];
}

export function sceneFactIds(scene: Omit<Scene, "id">): string[] {
  return scene.elements.map(builtIn).flatMap((element) => {
    if (element.kind === "figure") return [element.factId];
    if (element.kind !== "comparison") return [];
    return [...element.factIds, ...(element.result?.factId ? [element.result.factId] : [])];
  });
}

/** The rules that need the words, facts and other scenes. */
function checkScenes(
  edl: { words: WordToken[]; facts?: Fact[] | undefined; scenes?: Scene[] | undefined },
  ctx: z.RefinementCtx,
): void {
  const { words, facts = [], scenes = [] } = edl;
  const refuse = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: "custom", path, message });
  const position = new Map(words.map((word, index) => [word.id, index]));
  const at = (wordId: string) => position.get(wordId) ?? -1;

  facts.forEach((fact, index) => {
    if (fact.wordIds.some((id) => !position.has(id))) refuse(["facts", index, "wordIds"], "unknown word");
  });

  const factIds = new Set(facts.map(({ id }) => id));
  let previousEnd = -1;
  scenes.forEach((scene, index) => {
    const path = ["scenes", index];
    const [first, last] = [at(scene.firstWordId), at(scene.lastWordId)];
    const used = sceneWordIds(scene);
    if (used.some((id) => !position.has(id))) return refuse(path, "unknown word");
    if (last < first) return refuse([...path, "lastWordId"], "ends before it starts");
    if (first <= previousEnd) refuse([...path, "firstWordId"], "overlaps or precedes the previous scene");
    previousEnd = Math.max(previousEnd, last);
    if (used.some((id) => at(id) < first || at(id) > last)) refuse(path, "uses a word outside the scene");
    if (sceneFactIds(scene).some((id) => !factIds.has(id))) refuse([...path, "elements"], "unknown fact");
    if (scene.returnsTo !== null && !scenes.slice(0, index).some(({ id }) => id === scene.returnsTo)) {
      refuse([...path, "returnsTo"], "does not name an earlier scene");
    }

    scene.elements.forEach((element, position) => {
      for (const phrase of phrasesOfElement(element)) {
        const order = phrase.map(at);
        if (order.some((value, i) => i > 0 && value <= order[i - 1]!)) {
          refuse([...path, "elements", position, "wordIds"], "words are out of order");
        }
      }
      const drawn = builtIn(element);
      if (drawn.kind !== "comparison" || !drawn.result) return;
      // A part without a reveal is there from the start.
      const reveals = scene.reveals.filter((reveal) => reveal.element === position);
      const result = reveals.find(({ part }) => part === drawn.factIds.length);
      const shown = result ? at(result.wordId) : -1;
      if (reveals.some((reveal) => reveal !== result && at(reveal.wordId) > shown)) {
        refuse([...path, "reveals"], "the result comes before a bar");
      }
    });
  });
}

export const EdlV1Schema = z
  .strictObject({
    version: z.literal(1),
    meta: z
      .strictObject({
        fps: z.literal(30),
        width: z.literal([1080, 1920]),
        height: z.literal([1920, 1080]),
        sourceDurationMs: z.number().int().positive().max(MAX_SOURCE_DURATION_MS),
        /** The size of the source as the master shows it. Missing in older documents. */
        picture: z.strictObject({ width: z.int().positive(), height: z.int().positive() }).optional(),
      })
      .refine(({ width, height }) => Object.values(FORMATS).some((one) => one.width === width && one.height === height), {
        error: "unknown format",
      }),
    silenceThresholdMs: SilenceThresholdSchema.default(MIN_SILENCE_THRESHOLD_MS),
    paddingMs: z.number().int().min(0).max(200).default(DEFAULT_PADDING_MS),
    manualCuts: z.array(KeepSegmentSchema).default([]),
    keepSegments: z.array(KeepSegmentSchema).min(1),
    words: z.array(WordTokenSchema),
    captionStyle: CaptionStyleSchema,
    /** A copy of the chosen style folder. Missing in older documents. */
    style: StyleSchema.optional(),
    overlays: z.array(TitleOverlaySchema).max(8).default([]),
    /** Old documents only. Never played. */
    sfx: z.array(SfxCueSchema).max(60).default([]),
    // Auto Edit. Without defaults, so an older document stays exactly itself.
    protectedGaps: z.array(KeepSegmentSchema).max(200).optional(),
    speakerFocus: FocusPointSchema.optional(),
    /** The shots of the source and who is shown in them. Only with `meta.picture`. */
    views: z.array(ViewSchema).max(MAX_SHOTS).refine((views) => overlapIndexes(views).length === 0, { error: "views overlap" }).optional(),
    facts: z.array(FactSchema).max(100).optional(),
    scenes: z.array(SceneSchema).max(MAX_SCENES).optional(),
    music: MusicSchema.optional(),
    /** Names the makers of library files over the last seconds. Absent means no. */
    showCredits: z.boolean().optional(),
  })
  .superRefine((edl, ctx) => {
    const lists = {
      manualCuts: edl.manualCuts,
      keepSegments: edl.keepSegments,
      words: edl.words,
      overlays: edl.overlays,
      sfx: edl.sfx,
      protectedGaps: edl.protectedGaps ?? [],
      facts: edl.facts ?? [],
      scenes: edl.scenes ?? [],
    };
    for (const [name, items] of Object.entries(lists)) {
      for (const index of duplicateIndexes(items.map((item) => item.id))) {
        ctx.addIssue({
          code: "custom",
          path: [name, index, "id"],
          message: "duplicate id",
        });
      }
    }

    const timed = {
      manualCuts: edl.manualCuts,
      keepSegments: edl.keepSegments,
      words: edl.words,
      protectedGaps: edl.protectedGaps ?? [],
    };
    for (const [name, intervals] of Object.entries(timed)) {
      intervals.forEach((interval, index) => {
        if (interval.endMs > edl.meta.sourceDurationMs) {
          ctx.addIssue({
            code: "custom",
            path: [name, index, "endMs"],
            message: "past the end of the source",
          });
        }
      });
    }
    for (const name of ["keepSegments", "words"] as const) {
      for (const index of overlapIndexes(edl[name])) {
        ctx.addIssue({
          code: "custom",
          path: [name, index, "startMs"],
          message: "overlaps or precedes the previous item",
        });
      }
    }

    const wordIds = new Set(edl.words.map((word) => word.id));
    for (const name of ["overlays", "sfx"] as const) {
      edl[name].forEach((item, index) => {
        if (!wordIds.has(item.anchorWordId)) {
          ctx.addIssue({
            code: "custom",
            path: [name, index, "anchorWordId"],
            message: "unknown word",
          });
        }
      });
    }
    checkScenes(edl, ctx);
  });

/* --------------------------- Immutable evidence --------------------------- */

export const SilenceSchema = z
  .strictObject({ startMs: StartMsSchema, endMs: EndMsSchema })
  .refine(hasPositiveLength, positiveLength);

/** Detector output. Stored once at ingest and passed to every recompute. */
export const AnalysisSchema = z
  .strictObject({
    sourceDurationMs: z.number().int().positive().max(MAX_SOURCE_DURATION_MS),
    silences: z.array(SilenceSchema),
  })
  .superRefine((analysis, ctx) => {
    analysis.silences.forEach((silence, index) => {
      if (silence.endMs > analysis.sourceDurationMs) {
        ctx.addIssue({
          code: "custom",
          path: ["silences", index, "endMs"],
          message: "past the end of the source",
        });
      }
    });
    for (const index of overlapIndexes(analysis.silences)) {
      ctx.addIssue({
        code: "custom",
        path: ["silences", index, "startMs"],
        message: "overlaps or precedes the previous item",
      });
    }
  });

/**
 * One word as an STT adapter reports it, already in integer milliseconds.
 * This is the only contract that allows a missing time.
 */
export const TranscriptInputWordSchema = z.strictObject({
  text: z.string().trim().min(1),
  startMs: StartMsSchema.nullable(),
  endMs: z.number().int().nonnegative().nullable(),
  confidence: ConfidenceSchema,
  isFiller: z.boolean(),
});

/** One word after timestamp repair. `timing` says if any time was estimated. */
export const TranscriptWordSchema = z
  .strictObject({
    id: IdSchema,
    text: z.string().trim().min(1),
    startMs: StartMsSchema,
    endMs: EndMsSchema,
    confidence: ConfidenceSchema,
    isFiller: z.boolean(),
    timing: TimingSchema,
  })
  .refine(hasPositiveLength, positiveLength);

export const TranscriptSchema = z
  .strictObject({
    provider: z.enum(["deepgram", "sarvam", "whisper"]),
    model: z.string().trim().min(1),
    mode: z.enum(["default", "transcribe", "codemix", "translit", "verbatim"]),
    providerRequestId: z.string().trim().min(1).nullable(),
    words: z.array(TranscriptWordSchema),
  })
  .superRefine((transcript, ctx) => {
    for (const index of duplicateIndexes(transcript.words.map((w) => w.id))) {
      ctx.addIssue({
        code: "custom",
        path: ["words", index, "id"],
        message: "duplicate id",
      });
    }
    for (const index of overlapIndexes(transcript.words)) {
      ctx.addIssue({
        code: "custom",
        path: ["words", index, "startMs"],
        message: "overlaps or precedes the previous item",
      });
    }
  });

/* ---------------------------- Patch operations ---------------------------- */

function hasAnyField(patch: Record<string, unknown>): boolean {
  return Object.values(patch).some((value) => value !== undefined);
}
const nonEmpty = { error: "patch must change at least one field" };

export const CaptionStylePatchSchema = z
  .strictObject(captionStyleFields)
  .partial()
  .refine(hasAnyField, nonEmpty);

export const TitleOverlayPatchSchema = z
  .strictObject(titleOverlayFields)
  .partial()
  .refine(hasAnyField, nonEmpty);

export const ScenePatchSchema = z
  /** Null brings the usual move back. */
  .strictObject({ ...sceneFields, transition: TransitionSchema.nullable() })
  .partial()
  .refine(hasAnyField, nonEmpty);

const chatOperations = [
  z.strictObject({
    op: z.literal("update_caption_style"),
    patch: CaptionStylePatchSchema,
  }),
  z.strictObject({
    op: z.literal("set_word_emphasis"),
    wordIds: WordIdsSchema,
    emphasis: EmphasisSchema,
  }),
  z.strictObject({
    op: z.literal("update_word_text"),
    wordId: IdSchema,
    text: WordTextSchema,
  }),
  z.strictObject({
    op: z.literal("toggle_words_deleted"),
    wordIds: WordIdsSchema,
    deleted: z.boolean(),
  }),
  z.strictObject({
    op: z.literal("set_segment_deleted"),
    segmentId: IdSchema,
    deleted: z.boolean(),
  }),
  z.strictObject({
    op: z.literal("add_overlay"),
    overlay: TitleOverlaySchema.omit({ id: true }),
  }),
  z.strictObject({
    op: z.literal("update_overlay"),
    id: IdSchema,
    patch: TitleOverlayPatchSchema,
  }),
  z.strictObject({ op: z.literal("remove_overlay"), id: IdSchema }),
  z.strictObject({
    op: z.literal("set_silence_threshold"),
    thresholdMs: SilenceThresholdSchema,
  }),
  z.strictObject({
    op: z.literal("set_word_lettering"),
    wordIds: WordIdsSchema,
    lettering: LetteringSchema,
  }),
] as const;

/** What the user decides about the whole video. */
const lookOperations = [
  z.strictObject({ op: z.literal("set_format"), format: z.enum(VIDEO_FORMATS) }),
  /** Names a style. Its settings come from the server. */
  z.strictObject({ op: z.literal("set_style"), styleId: z.string().regex(STYLE_ID).max(40) }),
  z.strictObject({
    op: z.literal("set_view"),
    viewIds: z.array(IdSchema).min(1).max(MAX_SHOTS).refine(isUnique, { error: "view ids must be unique" }),
    show: ShowSchema,
  }),
  z.strictObject({ op: z.literal("remove_scene"), id: IdSchema }),
] as const;

export const EdlOperationSchema = z.discriminatedUnion("op", [
  ...chatOperations,
  ...lookOperations,
  z.strictObject({
    op: z.literal("set_gap_protected"),
    /** A silence of the analysis, see `gapId`. */
    gapId: IdSchema,
    protected: z.boolean(),
  }),
  z.strictObject({
    op: z.literal("set_speaker_focus"),
    focus: FocusPointSchema.nullable(),
  }),
  z.strictObject({
    op: z.literal("set_music"),
    /** Null takes it out. */
    music: MusicSchema.nullable(),
  }),
  z.strictObject({
    op: z.literal("update_music"),
    /** Only what changes, so that two quick changes never undo each other. */
    patch: MusicSchema.omit({ assetId: true }).partial().refine(hasAnyField, nonEmpty),
  }),
  z.strictObject({ op: z.literal("set_credits"), show: z.boolean() }),
  z.strictObject({
    op: z.literal("add_scene"),
    /** `returnsTo` may be "op:3" for a scene that operation 3 adds. */
    scene: z.strictObject(sceneFields).superRefine(checkScene),
  }),
  z.strictObject({
    op: z.literal("update_scene"),
    id: IdSchema,
    patch: ScenePatchSchema,
  }),
]);

/** What a proposal or the manual editor may ask for. It never contains times. */
export const EdlPatchResponseSchema = z.strictObject({
  summary: z.string().trim().min(1).max(200),
  operations: z.array(EdlOperationSchema).min(1).max(MAX_OPERATIONS),
});

/** What an edit by chat may ask for. It has no gaps, and new scenes come from the director. */
export const ChatOperationSchema = z.discriminatedUnion("op", [...chatOperations, ...lookOperations]);
export const ChatPatchResponseSchema = EdlPatchResponseSchema.extend({
  operations: z.array(ChatOperationSchema).min(1).max(25),
});

/* ---------------------------------- Types --------------------------------- */

export type CaptionPreset = z.infer<typeof CaptionPresetSchema>;
export type UserField = z.infer<typeof UserFieldSchema>;
export type Fact = z.infer<typeof FactSchema>;
export type BuiltInElement = z.infer<typeof BuiltInElementSchema>;
export type SceneElement = z.infer<typeof SceneElementSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type Transition = (typeof TRANSITIONS)[number];
export type Music = z.infer<typeof MusicSchema>;
export type WordToken = z.infer<typeof WordTokenSchema>;
export type KeepSegment = z.infer<typeof KeepSegmentSchema>;
export type CaptionStyle = z.infer<typeof CaptionStyleSchema>;
export type TitleOverlay = z.infer<typeof TitleOverlaySchema>;
export type EdlV1 = z.infer<typeof EdlV1Schema>;
export type Face = z.infer<typeof FaceSchema>;
export type SeenShot = z.infer<typeof SeenShotSchema>;
export type View = z.infer<typeof ViewSchema>;
export type Silence = z.infer<typeof SilenceSchema>;
export type Analysis = z.infer<typeof AnalysisSchema>;
export type TranscriptInputWord = z.infer<typeof TranscriptInputWordSchema>;
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;
export type Transcript = z.infer<typeof TranscriptSchema>;
export type EdlOperation = z.infer<typeof EdlOperationSchema>;
export type EdlPatchResponse = z.infer<typeof EdlPatchResponseSchema>;
