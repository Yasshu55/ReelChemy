// What browser tests share: a signed-in user, and storage in the browser.
import { readFile } from "node:fs/promises";
import type { BrowserContext } from "@playwright/test";
import { signAccessToken } from "../../apps/web/src/lib/auth.ts";
import type { WebEnv } from "../../apps/web/src/lib/env.ts";

/** Signs in without Google. */
export async function addSession(
  context: BrowserContext,
  env: WebEnv,
  userId: string,
): Promise<void> {
  const value = await signAccessToken(env, userId);
  await context.addCookies([
    { name: "rc_access", value, url: env.APP_ORIGIN, httpOnly: true, sameSite: "Lax" },
  ]);
}

export interface StorageOptions {
  /** The file any upload sends. Playwright does not expose its bytes. */
  upload?: string;
  /** The same for any upload of a picture. */
  picture?: string;
  /** Change these at any time to play a slow or failing network. */
  latencyMs?: number;
  refuse?: (url: URL) => boolean;
  /** Every address the browser read. */
  reads?: string[];
}

/**
 * Passes the browser's storage requests on to the stand-in. The browser itself
 * cannot load offline-fetch.ts.
 */
export async function routeStorage(
  context: BrowserContext,
  options: StorageOptions = {},
): Promise<void> {
  await context.route(/\.r2\.cloudflarestorage\.com\//, async (route) => {
    const request = route.request();
    const method = request.method();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
    };
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (method === "GET") options.reads?.push(request.url());
    if (options.latencyMs) {
      await new Promise((resolve) => setTimeout(resolve, options.latencyMs));
    }
    if (options.refuse?.(new URL(request.url()))) {
      return route.fulfill({ status: 403, headers });
    }
    const { range, "content-type": type } = request.headers();
    const response = await fetch(request.url(), {
      method,
      headers: { ...(range ? { range } : {}), ...(type ? { "content-type": type } : {}) },
      ...(method === "PUT" && options.upload
        ? { body: await readFile(type?.startsWith("image/") && options.picture ? options.picture : options.upload) }
        : {}),
    });
    await route
      .fulfill({
        status: response.status,
        headers: { ...Object.fromEntries(response.headers), ...headers },
        body: Buffer.from(await response.arrayBuffer()),
      })
      // The page can leave or drop the request first.
      .catch(() => undefined);
  });
}
