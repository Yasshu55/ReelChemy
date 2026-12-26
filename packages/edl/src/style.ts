import { z } from "zod";
import { INITIAL_PLACE, type VideoFormat } from "./format.ts";

/*
 * What a style folder may decide (SPEC.md §4). Every field has a default, and
 * all defaults together are the look of the documents from before there were
 * styles. A document keeps a whole copy, so a removed folder changes no video.
 */

export const STYLE_LAYOUTS = ["speaker", "split", "corner", "graphic", "band", "cover"] as const;
export const STYLE_GRAPHICS = ["asset", "paper_stack", "comparison", "takeaway", "evidence", "figure", "list", "card", "clip", "phrase", "contrast", "steps", "curve", "icons", "chat", "giant", "chapter", "generated"] as const;
const PANEL_LAYOUTS = ["split", "corner", "graphic", "band"] as const;

const Color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
/** May reach outside, where a window waits unseen. */
const Edge = z.number().min(-100).max(200);
/** Left, top, right and bottom in percent of the picture. */
const BoxSchema = z
  .tuple([Edge, Edge, Edge, Edge])
  .refine(([left, top, right, bottom]) => right > left && bottom > top, { error: "a box is [left, top, right, bottom]" });

const LayoutSchema = z.strictObject({
  /** The window of the speaker. */
  speaker: BoxSchema.optional(),
  /** Where graphics go. With a panel, the edge of the panel. */
  graphic: BoxSchema.optional(),
  /** The middle in percent from the top, and the height in pixels. */
  caption: z.strictObject({ center: z.number().min(0).max(100), height: z.number().min(80).max(420) }).optional(),
});
const LayoutsSchema = z.strictObject({
  speaker: LayoutSchema.extend({
    /** Where a name or a call to action goes. */
    card: BoxSchema.optional(),
  }).optional(),
  split: LayoutSchema.optional(),
  corner: LayoutSchema.optional(),
  graphic: LayoutSchema.optional(),
  band: LayoutSchema.optional(),
  cover: LayoutSchema.optional(),
});

/** What is missing is as on the page. */
const SheetColorsSchema = z.strictObject({
  paper: Color.optional(),
  sheet: Color.optional(),
  line: Color.optional(),
  ink: Color.optional(),
  muted: Color.optional(),
  accent: Color.optional(),
  shine: Color.nullable().optional(),
  bar: Color.optional(),
});

const PlaceSchema = z.strictObject({
  positionY: z.number().min(15).max(85).optional(),
  fontSize: z.number().int().min(36).max(96).optional(),
  wordsPerLine: z.number().int().min(1).max(5).optional(),
});

export const STYLE_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export const StyleSchema = z.strictObject({
  /** The name of its folder. */
  id: z.string().regex(STYLE_ID).max(40),
  name: z.string().trim().min(1).max(40),
  /** One sentence for the user. */
  description: z.string().trim().min(1).max(160).default("Warm paper, ink and one accent."),
  colors: z
    .strictObject({
      paper: Color.default("#FAF7F1"),
      /** The lines on the paper. */
      grid: Color.default("#F2EDE3"),
      /** Cards and pictures. */
      sheet: Color.default("#FFFFFF"),
      line: Color.default("#E4DDD0"),
      ink: Color.default("#1A1714"),
      muted: Color.default("#6F6557"),
      /** Used where the color that the user chose cannot be read. */
      accent: Color.default("#D9480F"),
      /** Large words in the accent run from it to this color, like gold. */
      shine: Color.nullable().default(null),
      /** The bars that a comparison is not about. */
      bar: Color.default("#1A1714"),
      /** Of a marker pen. It lies over print, so it multiplies. */
      marker: Color.default("#FFE66B"),
    })
    .prefault({}),
  background: z
    .strictObject({
      /**
       * "glow" goes from the color of the grid in the middle to that of the
       * paper. "footage" is the speaker's own shot, blurred and dark.
       */
      pattern: z.enum(["grid", "plain", "glow", "footage"]).default("grid"),
      size: z.number().int().min(20).max(200).default(54),
    })
    .prefault({}),
  captions: z
    .strictObject({
      preset: z.enum(["bold-pop", "highlight-box", "minimal-clean", "signature"]).default("signature"),
      textColor: Color.default("#FFFFFF"),
      highlightColor: Color.default("#F5A742"),
      uppercase: z.boolean().default(false),
      /** The corners of the block behind a focus on paper, in parts of the letters. */
      blockRadius: z.number().min(0).max(0.5).default(0),
      /** The words that matter. Usually a block on paper and only a color on footage. */
      focus: z
        .strictObject({
          as: z.enum(["usual", "text", "block"]).default("usual"),
          /** Next to a plain word. */
          scale: z.number().min(1).max(1.8).default(1),
          uppercase: z.boolean().default(false),
        })
        .prefault({}),
      vertical: PlaceSchema.prefault({}),
      horizontal: PlaceSchema.prefault({}),
    })
    .prefault({}),
  graphics: z
    .strictObject({
      /** One card that holds the whole graphic. */
      panel: z
        .strictObject({
          radius: z.number().min(0).max(80).default(28),
          padding: z.number().min(0).max(100).default(48),
          layouts: z.array(z.enum(PANEL_LAYOUTS)).min(1).default([...PANEL_LAYOUTS]),
        })
        .nullable()
        .default(null),
      /** The colors on that card and on small ones, for white sheets on a dark page. */
      onSheet: SheetColorsSchema.prefault({}),
      heading: z.enum(["capitals", "pill", "title"]).default("capitals"),
      rows: z.enum(["cards", "lines"]).default("cards"),
      share: z.enum(["squares", "dots"]).default("squares"),
      figure: z.enum(["accent", "ink"]).default("accent"),
      card: z.enum(["bar", "plain"]).default("bar"),
      /** Rings, arrows and underlines as if drawn by hand, or none but plain frames. */
      marks: z.enum(["drawn", "clean"]).default("drawn"),
      /** Whether the title of a chapter stays, small, over the graphics that follow. */
      chapter: z.enum(["leaves", "stays"]).default("leaves"),
      /** Clips that fill the picture: from edge to edge, or as cards on the page. */
      clips: z.enum(["edges", "cards"]).default("edges"),
    })
    .prefault({}),
  /** Giant words behind the speaker. */
  giant: z
    .strictObject({
      /** The heavy sans of the app, or tall, narrow capitals. Only for Latin letters. */
      letters: z.enum(["sans", "narrow"]).default("sans"),
      color: z.enum(["text", "accent"]).default("text"),
      /** How dark everything but the people becomes meanwhile. 1 is black. */
      dim: z.number().min(0).max(1).default(0.35),
      /** Where the words cross the body, their edge still shows. */
      outline: z.boolean().default(false),
      /** A thin frame and a dotted line around the picture. */
      frame: z.boolean().default(false),
    })
    .prefault({}),
  /** The picture of the speaker. 1 is as it was filmed. */
  footage: z
    .strictObject({
      saturation: z.number().min(0).max(1.5).default(1),
      brightness: z.number().min(0.6).max(1.2).default(1),
      contrast: z.number().min(0.8).max(1.4).default(1),
    })
    .prefault({}),
  motion: z
    .strictObject({
      /** How crooked pictures lie. 0 is straight, 1 is like paper on a desk. */
      tilt: z.number().min(0).max(1.5).default(1),
      /** How far things rise as they appear. 1 is the usual way. */
      rise: z.number().min(0).max(2).default(1),
    })
    .prefault({}),
  window: z
    .strictObject({
      radius: z.number().min(0).max(120).optional(),
      /** A soft window fades into the page where it does not touch the edge of the picture. */
      edge: z.enum(["clean", "soft"]).default("clean"),
    })
    .prefault({}),
  /** Only what differs from the usual places. */
  layouts: z.strictObject({ vertical: LayoutsSchema.prefault({}), horizontal: LayoutsSchema.prefault({}) }).prefault({}),
  /** What the AI may use, and how much of it. */
  uses: z
    .strictObject({
      layouts: z.array(z.enum(STYLE_LAYOUTS)).min(1).default([...STYLE_LAYOUTS]),
      graphics: z.array(z.enum(STYLE_GRAPHICS)).min(1).default([...STYLE_GRAPHICS]),
      handwriting: z.boolean().default(true),
      /** Null leaves it to the video. */
      scenesPerMinute: z.number().int().min(1).max(20).nullable().default(null),
    })
    .prefault({}),
});
export type Style = z.infer<typeof StyleSchema>;
export type StyleBox = z.infer<typeof BoxSchema>;

/** One moment of a reference video, in our own words (`beats.json`). */
const BeatSchema = z
  .strictObject({
    reference: z.string().min(1).max(60),
    /** In seconds of the reference. */
    from: z.number().min(0),
    to: z.number().positive(),
    /** What the line is about, never a quotation. */
    said: z.string().min(1).max(160),
    shown: z.string().min(1).max(200),
  })
  .refine(({ from, to }) => to > from, { error: "a beat ends after it starts" });
export const StyleBeatsSchema = z.array(BeatSchema).max(40);
export type StyleBeat = z.infer<typeof BeatSchema>;

export const ORIGINAL_STYLE: Style = StyleSchema.parse({ id: "paper", name: "Paper" });

/** A private style of a user, made from a reference video. No folder may have such a name. */
export const OWN_STYLE_ID = /^own-[0-9a-f]{32}$/;
export const ownStyleId = (rowId: string) => `own-${rowId.replaceAll("-", "")}`;
/** The ID of the row behind it, or null for a folder. */
export const rowOfStyle = (styleId: string | undefined): string | null =>
  styleId !== undefined && OWN_STYLE_ID.test(styleId) ? styleId.slice(4).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5") : null;

/** The look and place of captions before anybody changed them. */
export function initialCaptions({ captions }: Style, format: VideoFormat) {
  const { preset, textColor, highlightColor, uppercase } = captions;
  const place = { ...INITIAL_PLACE[format] };
  for (const field of PLACE_FIELDS) place[field] = captions[format][field] ?? place[field];
  return { preset, textColor, highlightColor, uppercase, ...place };
}
const PLACE_FIELDS = ["positionY", "fontSize", "wordsPerLine"] as const;
type Place = Record<(typeof PLACE_FIELDS)[number], number>;

/** Moves what the user left as it was to its place in another format or style. */
export function moveCaptions<T extends Place>(captions: T, before: Place, after: Place): T {
  const moved = { ...captions };
  for (const field of PLACE_FIELDS) {
    if (captions[field] === before[field]) moved[field] = after[field] as T[typeof field];
  }
  return moved;
}
