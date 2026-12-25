// The user's own copy of a style: the folder, and what the user asked for in
// the chat with "always". The folder itself never changes.
import type { EdlOperation, Style } from "@reelchemy/edl";
import { z } from "zod";
import { listRules, type OwnCaptions, removeRule, type StyleRule } from "../db/style-rules";
import { DEFAULT_STYLE, STYLES } from "../styles";
import { guideOf } from "../styles/guide";
import { requireAuth } from "./auth";
import { HttpError } from "./http";
import { requireOrigin } from "./origin";
import type { AuthContext } from "./refresh";

const noStore = { headers: { "cache-control": "no-store" } };

const isFor = (styleId: string) => (rule: StyleRule) => rule.styleId === styleId;

/** With the captions that the user always wants. The latest wish counts. */
export function ownStyle(style: Style, rules: readonly StyleRule[]): Style {
  const wanted = rules.filter(isFor(style.id)).flatMap(({ captions }) => captions ?? []);
  return wanted.length === 0 ? style : { ...style, captions: Object.assign({}, style.captions, ...wanted) as Style["captions"] };
}
export const ownStyles = (rules: readonly StyleRule[]): Style[] => STYLES.map((style) => ownStyle(style, rules));

/** The rules of the style, and those of the user. */
export function ownGuide(style: Style | undefined, rules: readonly StyleRule[]): string | undefined {
  const guide = guideOf(style);
  const own = rules.filter(isFor(style?.id ?? DEFAULT_STYLE)).map(({ rule }) => `- ${rule.replace(/\s+/g, " ")}`);
  if (own.length === 0) return guide;
  return [guide, `What this user always wants in this style. It counts more than the style, but never more than the facts and the limits above:\n${own.join("\n")}`].filter(Boolean).join("\n\n");
}

/** What a changed caption style means for later videos. Size and place depend on the video. */
export function ownCaptions(operations: readonly EdlOperation[]): OwnCaptions | null {
  const own: OwnCaptions = {};
  for (const operation of operations) {
    if (operation.op !== "update_caption_style") continue;
    const { preset, textColor, highlightColor, uppercase } = operation.patch;
    if (preset !== undefined) own.preset = preset;
    if (textColor !== undefined) own.textColor = textColor;
    if (highlightColor !== undefined) own.highlightColor = highlightColor;
    if (uppercase !== undefined) own.uppercase = uppercase;
  }
  return Object.keys(own).length > 0 ? own : null;
}

/** What the browser shows. */
export type StyleRuleView = Pick<StyleRule, "id" | "styleId" | "rule">;

export async function showRules(request: Request, { env, db }: AuthContext): Promise<Response> {
  const { userId } = await requireAuth(request, env);
  const rules = (await listRules(db, userId)).map(({ id, styleId, rule }): StyleRuleView => ({ id, styleId, rule }));
  return Response.json({ rules }, noStore);
}

export async function forgetRule(request: Request, id: string, { env, db }: AuthContext): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  if (!z.uuid().safeParse(id).success || !(await removeRule(db, userId, id))) throw new HttpError(404, "not_found");
  return Response.json({ removed: true }, noStore);
}
