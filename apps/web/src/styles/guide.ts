import type { Style } from "@reelchemy/edl";
import { DEFAULT_STYLE } from ".";
import { GUIDES } from "./guides";

/** The rules that the AI follows. A style whose folder is gone has only its settings. Server only. */
export const guideOf = (style: Style | undefined): string | undefined => GUIDES[style?.id ?? DEFAULT_STYLE];
