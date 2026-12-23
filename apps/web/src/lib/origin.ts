import type { WebEnv } from "./env";
import { HttpError } from "./http";

/** Call first in every route that changes state on behalf of a browser. */
export function requireOrigin(
  request: Request,
  env: Pick<WebEnv, "APP_ORIGIN">,
): void {
  // An absent header is null and an opaque origin is "null". Neither matches.
  if (request.headers.get("origin") !== env.APP_ORIGIN) {
    throw new HttpError(403, "bad_origin");
  }
}
