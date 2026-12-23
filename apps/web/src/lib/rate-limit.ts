import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client";
import { HttpError } from "./http";

const WINDOW_SECONDS = 10 * 60;

/**
 * Cloudflare always sets this header itself, so a caller cannot forge it there.
 * Forwarding headers can be forged and are ignored. Local requests share one
 * bucket.
 */
export function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip") ?? "local";
}

/**
 * Counts one attempt and throws 429 once the bucket passes its limit for the
 * current ten minutes. One statement, so parallel requests cannot slip past.
 */
export async function takeToken(
  db: Db,
  bucket: string,
  limit: number,
): Promise<void> {
  const { rows } = await db.execute(sql`
    with expired as (
      delete from rate_limits where window_start < now() - interval '1 day'
    )
    insert into rate_limits as r (bucket, window_start, count)
    values (
      ${bucket},
      to_timestamp(floor(extract(epoch from now()) / ${WINDOW_SECONDS}::int) * ${WINDOW_SECONDS}::int),
      1
    )
    on conflict (bucket, window_start) do update set count = r.count + 1
    returning count`);
  const { count } = z.object({ count: z.int() }).parse(rows[0]);
  if (count > limit) {
    throw new HttpError(429, "rate_limited", {
      "retry-after": String(WINDOW_SECONDS),
    });
  }
}
