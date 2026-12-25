import type { CaptionStyle } from "@reelchemy/edl";
import { and, asc, count, eq } from "drizzle-orm";
import type { Db } from "./client";
import { styleRules } from "./schema";

// What users want in every video of a style. Every query filters by the owner.

/** More than this would crowd out the rules of the style itself. */
export const MAX_RULES = 12;
/** The part of the caption style that fits both formats. */
export type OwnCaptions = Partial<Pick<CaptionStyle, "preset" | "textColor" | "highlightColor" | "uppercase">>;
export type StyleRule = Pick<typeof styleRules.$inferSelect, "id" | "styleId" | "rule" | "captions">;

export function listRules(db: Db, userId: string): Promise<StyleRule[]> {
  return db
    .select({ id: styleRules.id, styleId: styleRules.styleId, rule: styleRules.rule, captions: styleRules.captions })
    .from(styleRules)
    .where(eq(styleRules.userId, userId))
    .orderBy(asc(styleRules.createdAt), asc(styleRules.id));
}

/** False if the list of this style is full. The same rule is kept once. */
export async function addRule(db: Db, row: { userId: string; styleId: string; rule: string; captions: OwnCaptions | null }): Promise<boolean> {
  const own = and(eq(styleRules.userId, row.userId), eq(styleRules.styleId, row.styleId));
  const [found] = await db.select({ rules: count() }).from(styleRules).where(own);
  if ((found?.rules ?? 0) >= MAX_RULES) return false;
  await db
    .insert(styleRules)
    .values(row)
    .onConflictDoUpdate({ target: [styleRules.userId, styleRules.styleId, styleRules.rule], set: { captions: row.captions } });
  return true;
}

export async function removeRule(db: Db, userId: string, id: string): Promise<boolean> {
  const removed = await db.delete(styleRules).where(and(eq(styleRules.id, id), eq(styleRules.userId, userId))).returning({ id: styleRules.id });
  return removed.length === 1;
}
