// The user's own copy of a style: the folder, and what the user asked for in
// the chat with "always". The folder itself never changes.
import { OWN_STYLE_NOTE } from "@reelchemy/editorial";
import type { EdlOperation, Style } from "@reelchemy/edl";
import { z } from "zod";
import type { Db } from "../db/client";
import { listRules, type OwnCaptions, removeRule, type StyleRule } from "../db/style-rules";
import { findReadyStyle, readyStyles } from "../db/user-styles";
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
/** Every style that the user can choose: the folders, and those made from their own reference videos. */
export async function stylesOf(db: Db, userId: string, rules: readonly StyleRule[]): Promise<Style[]> {
  return [...STYLES, ...(await readyStyles(db, userId))].map((style) => ownStyle(style, rules));
}

/** The rules of the style, and those of the user. A private style that was deleted has only its settings. */
export async function guideFor(db: Db, userId: string, style: Style | undefined, rules: readonly StyleRule[]): Promise<string | undefined> {
  const own = await findReadyStyle(db, userId, style?.id);
  return ownGuide(style, rules, own?.guide ? `${OWN_STYLE_NOTE}\n\n${own.guide}` : guideOf(style));
}
function ownGuide(style: Style | undefined, rules: readonly StyleRule[], guide: string | undefined): string | undefined {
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
