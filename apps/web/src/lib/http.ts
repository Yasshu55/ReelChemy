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
