import { z } from "zod";

/*
 * Contracts from SPEC.md §4. Absolute times are integer milliseconds on the
 * source clock. Intervals are half-open: [startMs, endMs).
 */

export const MAX_SOURCE_DURATION_MS = 60_000;
export const MIN_SILENCE_THRESHOLD_MS = 150;
export const MAX_SILENCE_THRESHOLD_MS = 1_500;
export const DEFAULT_PADDING_MS = 60;
export const MAX_WORD_LENGTH = 64;
/** Bounds the ID lists in one operation. 60 s of speech is about 200 words. */
export const MAX_WORD_IDS = 2_000;

export const CaptionPresetSchema = z.enum([
  "bold-pop",
  "highlight-box",
  "minimal-clean",
]);
export const SfxTypeSchema = z.enum(["whoosh", "pop", "ding", "thud"]);
export const EmphasisSchema = z.enum(["none", "accent", "hook"]);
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

export const EdlV1Schema = z
  .strictObject({
    version: z.literal(1),
    meta: z.strictObject({
      fps: z.literal(30),
      width: z.literal(1080),
      height: z.literal(1920),
      sourceDurationMs: z.number().int().positive().max(MAX_SOURCE_DURATION_MS),
    }),
    silenceThresholdMs: SilenceThresholdSchema.default(MIN_SILENCE_THRESHOLD_MS),
    paddingMs: z.number().int().min(0).max(200).default(DEFAULT_PADDING_MS),
    manualCuts: z.array(KeepSegmentSchema).default([]),
    keepSegments: z.array(KeepSegmentSchema).min(1),
    words: z.array(WordTokenSchema),
    captionStyle: CaptionStyleSchema,
    overlays: z.array(TitleOverlaySchema).max(8).default([]),
    sfx: z.array(SfxCueSchema).max(12).default([]),
  })
  .superRefine((edl, ctx) => {
    const lists = {
      manualCuts: edl.manualCuts,
      keepSegments: edl.keepSegments,
      words: edl.words,
      overlays: edl.overlays,
      sfx: edl.sfx,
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
    provider: z.enum(["deepgram", "sarvam"]),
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

const WordIdsSchema = z
  .array(IdSchema)
  .min(1)
  .max(MAX_WORD_IDS)
  .refine((ids) => new Set(ids).size === ids.length, {
    error: "word ids must be unique",
  });

export const CaptionStylePatchSchema = z
  .strictObject(captionStyleFields)
  .partial()
  .refine(hasAnyField, nonEmpty);

export const TitleOverlayPatchSchema = z
  .strictObject(titleOverlayFields)
  .partial()
  .refine(hasAnyField, nonEmpty);

export const EdlOperationSchema = z.discriminatedUnion("op", [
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
    op: z.literal("add_sfx"),
    sfx: SfxCueSchema.omit({ id: true }),
  }),
  z.strictObject({ op: z.literal("remove_sfx"), id: IdSchema }),
  z.strictObject({
    op: z.literal("set_silence_threshold"),
    thresholdMs: SilenceThresholdSchema,
  }),
]);

/** What a model or the manual editor may return. It never contains times. */
export const EdlPatchResponseSchema = z.strictObject({
  summary: z.string().trim().min(1).max(200),
  operations: z.array(EdlOperationSchema).min(1).max(25),
});

/* ---------------------------------- Types --------------------------------- */

export type CaptionPreset = z.infer<typeof CaptionPresetSchema>;
export type SfxType = z.infer<typeof SfxTypeSchema>;
export type WordToken = z.infer<typeof WordTokenSchema>;
export type KeepSegment = z.infer<typeof KeepSegmentSchema>;
export type CaptionStyle = z.infer<typeof CaptionStyleSchema>;
export type TitleOverlay = z.infer<typeof TitleOverlaySchema>;
export type SfxCue = z.infer<typeof SfxCueSchema>;
export type EdlV1 = z.infer<typeof EdlV1Schema>;
export type Silence = z.infer<typeof SilenceSchema>;
export type Analysis = z.infer<typeof AnalysisSchema>;
export type TranscriptInputWord = z.infer<typeof TranscriptInputWordSchema>;
export type TranscriptWord = z.infer<typeof TranscriptWordSchema>;
export type Transcript = z.infer<typeof TranscriptSchema>;
export type EdlOperation = z.infer<typeof EdlOperationSchema>;
export type EdlPatchResponse = z.infer<typeof EdlPatchResponseSchema>;
