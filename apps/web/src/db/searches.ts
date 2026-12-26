import { and, eq, gt } from "drizzle-orm";
import type { Db } from "./client";
import { stockSearches } from "./schema";

/** An answer that is still fresh. Null if there is none. The caller checks its shape. */
export async function findSearch(db: Db, key: string): Promise<unknown> {
  const [found] = await db
    .select({ answer: stockSearches.answer })
    .from(stockSearches)
    .where(and(eq(stockSearches.key, key), gt(stockSearches.expiresAt, new Date())));
  return found?.answer ?? null;
}

/** Writes over an older answer to the same question. */
export async function saveSearch(db: Db, key: string, answer: unknown, expiresAt: Date): Promise<void> {
  await db
    .insert(stockSearches)
    .values({ key, answer, expiresAt })
    .onConflictDoUpdate({ target: stockSearches.key, set: { answer, expiresAt } });
}
