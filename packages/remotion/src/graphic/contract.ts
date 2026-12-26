// What a drawing by a model gets, and what the page around it and the page
// that runs it say to each other (SPEC.md §7.10).

export interface GraphicColors {
  /** What the drawing lies on. It is there already, so the drawing never paints it. */
  background: string;
  text: string;
  muted: string;
  accent: string;
  line: string;
  /** Of cards. */
  card: string;
  /** The quieter of two things. */
  second: string;
}
/** Everything that the component is given. No time of the source is ever part of it. */
export interface GraphicProps {
  width: number;
  height: number;
  durationInFrames: number;
  colors: GraphicColors;
  /** Font families. */
  fonts: { main: string; hand: string; narrow: string };
  /** Frames are counted from the start of the scene. */
  words: { text: string; startFrame: number; endFrame: number }[];
}

/** A type, not an interface: Remotion needs props assignable to a record. */
export type GraphicPageProps = {
  /** Where the frame with the drawing is served. */
  page: string;
  graphic: GraphicProps;
  /** Behind a still, as in the video. Without it everything else is see-through. */
  background: string | null;
};

export type ToDrawing = { type: "draw"; frame: number; props: GraphicProps; fonts: string };
export type FromDrawing = { type: "ready" } | { type: "drawn"; frame: number } | { type: "failed"; message: string };

/** The film goes on this long after its scene, while the next one arrives. */
export const TAIL_FRAMES = 12;
/** Before the message of an error, so that the worker can tell it from others. */
export const DRAWING_ERROR = "drawing failed: ";
