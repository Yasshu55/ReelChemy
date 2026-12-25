import { ORIGINAL_STYLE, type Style } from "@reelchemy/edl";
import { STYLES } from "./list";

// The styles that can be chosen. The lists beside this file are generated.
export { STYLES };
export const DEFAULT_STYLE = ORIGINAL_STYLE.id;
export const findStyle = (id: string): Style | undefined => STYLES.find((style) => style.id === id);
export const previewOf = (id: string) => `/styles/${id}.jpg`;
