// How much every kind of call may write, and how long it may take
// (SPEC.md §7.8). Thinking counts toward the tokens. This is the only place
// for these numbers.

/** For an edit, or ideas for it. */
const PLANNING = { maxOutputTokens: 32_000, timeoutMs: 720_000 };
/** For a question about a whole speech, a plan or an edit. */
const THINKING = { maxOutputTokens: 16_000, timeoutMs: 360_000 };
/** For a few words about pictures. */
const LOOKING = { maxOutputTokens: 8_000, timeoutMs: 180_000 };

/**
 * What a call is for. A model writes about 45 to 100 tokens in a second, so
 * each time fits its tokens. A new kind of call gets a line here.
 */
export const CALLS = {
  picture: LOOKING,
  /** A style from the pictures of a reference video. */
  style: THINKING,
  storyboard: THINKING,
  plan: PLANNING,
  critic: THINKING,
  /** Better versions of what the critic found weak. */
  better: PLANNING,
  clips: LOOKING,
  /** The code of one graphic, and once a correction of it. */
  graphic: THINKING,
  /** A look at stills of it. */
  graphic_look: LOOKING,
  check: THINKING,
  /** Another idea for a scene in which the check found a fault. */
  fix: PLANNING,
  /** Another idea that the user asks for in the review of a plan. */
  idea: PLANNING,
  chat: THINKING,
  /** A scene that the chat asks for. */
  scene: THINKING,
} as const satisfies Record<string, { maxOutputTokens: number; timeoutMs: number }>;
export type CallStep = keyof typeof CALLS;

/** What is left for a repair if the first answer took all of its time. */
const REPAIR_TIME_MS = 180_000;
/** For an answer and its repair together. */
export const talkTime = (step: CallStep) => CALLS[step].timeoutMs + REPAIR_TIME_MS;
/** A repair needs about as long as the answer it repairs. Below this none starts. */
export const MIN_REPAIR_MS = 60_000;

/** The critic, and the better ideas after it. */
export const IMPROVE_TIME_MS = CALLS.critic.timeoutMs + CALLS.better.timeoutMs;
/** All parts of a long video, without the critic. */
export const PARTS_TIME_MS = 1_800_000;

/** Writing, drawing and looking at all graphics of an edit. What is not done by then gives way to a usual element. */
export const GRAPHICS_TIME_MS = 1_200_000;

/** The look at the finished edit with everything it leads to. What is not done by then is left out. */
export const CHECK_TIME_MS = 1_800_000;
/** Drawing the stills again, and a second look at them. */
export const SECOND_LOOK_MS = CALLS.check.timeoutMs + 60_000;

/** All scenes that one request in the chat asks for. */
export const DESIGN_TIME_MS = 900_000;

/**
 * OpenAI and Gemini answer in one piece, and Node.js stops waiting for the
 * start of an answer after 300 s. This ends such a call before that, so it is
 * recorded as what it is.
 */
export const UNSTREAMED_TIME_MS = 290_000;

/**
 * The most that a model can write, where that is less than the limits above.
 * From https://developers.openai.com/api/docs/models on 2026-12-26.
 */
const SMALL_MODELS: [RegExp, number][] = [[/^gpt-4o/, 16_384]];
export const within = (model: string, maxOutputTokens: number) =>
  Math.min(maxOutputTokens, SMALL_MODELS.find(([name]) => name.test(model))?.[1] ?? maxOutputTokens);
