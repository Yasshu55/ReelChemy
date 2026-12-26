// The only thing that the browser of a drawing can reach (SPEC.md §7.10). It
// hands out a fixed list of files, and the browser sends every connection
// through it, also those to this machine. So the code of a drawing finds
// neither the network, nor Remotion's own server with its /proxy, nor any
// other program that listens here.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";

const FONTS = ["Manrope", "Caveat", "Anton"];
/** Made by scripts/bundle.ts. */
export const RUNTIME_FILE = "drawing-runtime.js";

interface Served {
  type: string;
  body: () => Promise<Buffer | string>;
  policy?: string;
}

export interface Gate {
  /** For Remotion. */
  serveUrl: string;
  /** The page of the drawing. */
  page: string;
  /** Settings of the browser that send everything here. */
  flags: Record<string, string | boolean>;
  /** What was asked for and refused, without anything that a drawing could write into a log. */
  refused: number;
}

/**
 * @param bundle folder made by scripts/bundle.ts
 * @param script from compile.ts
 */
export async function withGate<T>(bundle: string, script: string, work: (gate: Gate) => Promise<T>): Promise<T> {
  const folder = `/${randomUUID()}`;
  const files = new Map<string, Served>();
  let origin = "";
  const server = createServer((request, response) => {
    answer(request, response).catch(() => response.destroy());
  });
  const gate: Gate = { serveUrl: "", page: "", flags: {}, refused: 0 };

  async function answer({ method, url = "" }: IncomingMessage, response: ServerResponse) {
    // A browser behind a proxy sends the whole address.
    const target = URL.canParse(url, origin) ? new URL(url, origin) : null;
    const file = method === "GET" && target?.origin === origin ? files.get(target.pathname) : undefined;
    if (!file) {
      // Remotion asks for these by itself.
      if (target?.origin !== origin || !/\.(ico|map)$/.test(target.pathname)) gate.refused += 1;
      response.writeHead(404).end();
      return;
    }
    const body = await file.body();
    response.writeHead(200, {
      "content-type": file.type,
      "content-length": Buffer.byteLength(body),
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      // The frame has no origin of its own, and a font needs this.
      "access-control-allow-origin": "*",
      ...(file.policy ? { "content-security-policy": file.policy } : {}),
    });
    response.end(body);
  }
  // Nothing encrypted and no web socket ever gets a connection.
  const hangUp = (_: IncomingMessage, socket: { destroy: () => void }) => {
    gate.refused += 1;
    socket.destroy();
  };
  server.on("connect", hangUp);
  server.on("upgrade", hangUp);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  origin = `http://127.0.0.1:${address && typeof address === "object" ? address.port : 0}`;
  gate.serveUrl = `${origin}/`;
  gate.page = `${origin}${folder}/page.html`;
  gate.flags = { "no-proxy-server": false, "proxy-server": origin, "proxy-bypass-list": "<-loopback>", "force-webrtc-ip-handling-policy": "disable_non_proxied_udp" };

  const js = "text/javascript; charset=utf-8";
  const html = "text/html; charset=utf-8";
  const fromDisk = (type: string, file: string, policy?: string): Served => ({ type, body: () => readFile(file), ...(policy ? { policy } : {}) });
  // Our own page around the drawing. The drawing cannot take its frame elsewhere either.
  const outer = `default-src 'none'; script-src ${origin} 'unsafe-inline'; style-src 'unsafe-inline'; connect-src ${origin}; img-src ${origin} data:; font-src ${origin}; frame-src ${gate.page}; base-uri 'none'; form-action 'none'`;
  const index = fromDisk(html, path.join(bundle, "index.html"), outer);
  files.set("/", index).set("/index.html", index);
  for (const name of existsSync(bundle) ? readdirSync(bundle) : []) {
    if (name.endsWith(".js") && name !== RUNTIME_FILE) files.set(`/${name}`, fromDisk(js, path.join(bundle, name)));
  }
  for (const name of FONTS) files.set(`/public/fonts/${name}.ttf`, fromDisk("font/ttf", path.join(bundle, "public/fonts", `${name}.ttf`)));
  const inner = `sandbox allow-scripts; default-src 'none'; script-src ${origin}${folder}/runtime.js ${origin}${folder}/drawing.js; font-src ${origin}/public/fonts/; base-uri 'none'; form-action 'none'; webrtc 'block'`;
  files.set(`${folder}/page.html`, { type: html, policy: inner, body: async () => '<!doctype html><html><head><meta charset="utf-8"></head><body><script src="runtime.js"></script><script src="drawing.js"></script></body></html>' });
  files.set(`${folder}/runtime.js`, fromDisk(js, path.join(bundle, RUNTIME_FILE)));
  files.set(`${folder}/drawing.js`, { type: js, body: async () => script });

  try {
    return await work(gate);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
