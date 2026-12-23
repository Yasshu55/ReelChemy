import type { z } from "zod";

/** An expected refusal. The code is safe to show to the caller. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    code: string,
    headers: Record<string, string> = {},
  ) {
    super(code);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/** Turns an HttpError into its response. Next.js reports anything else as 500. */
export async function respond(
  handler: () => Promise<Response>,
): Promise<Response> {
  try {
    return await handler();
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return Response.json(
      { error: error.code },
      {
        status: error.status,
        headers: { "cache-control": "no-store", ...error.headers },
      },
    );
  }
}

/** Reads a small JSON body and validates it. */
export async function readJson<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxLength = 10_000,
): Promise<T> {
  if (Number(request.headers.get("content-length") ?? 0) > maxLength) {
    throw new HttpError(413, "body_too_large");
  }
  const text = await request.text();
  if (text.length > maxLength) throw new HttpError(413, "body_too_large");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_request");
  }
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, "invalid_request");
  return result.data;
}
