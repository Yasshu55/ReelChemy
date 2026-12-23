// Adds missing session settings to .env.local. Never replaces or prints a value.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

/** @returns {Record<string, string>} */
export function createSigningSettings() {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y, d } = privateKey.export({ format: "jwk" });
  const kid = randomBytes(8).toString("hex");
  const publicJwk = { kty, crv, x, y, kid, alg: "ES256", use: "sig" };
  return {
    JWT_ACTIVE_KID: kid,
    JWT_PRIVATE_KEY: JSON.stringify({ ...publicJwk, d }),
    JWT_PUBLIC_KEYS: JSON.stringify({ keys: [publicJwk] }),
  };
}

/**
 * @param {string} text current file content
 * @returns {{ text: string, added: string[] }}
 */
export function addMissing(text) {
  const current = parseEnv(text);
  const signing = createSigningSettings();
  const present = Object.keys(signing).filter((name) => current[name]);
  // A new key beside an old one would not match it.
  if (present.length > 0 && present.length < Object.keys(signing).length) {
    throw new Error(
      `Only ${present.join(", ")} set. Clear all JWT_ key settings, then run this again.`,
    );
  }
  /** @type {Record<string, string>} */
  const wanted = {
    JWT_ISSUER: current.APP_ORIGIN || "http://localhost:3000",
    JWT_AUDIENCE: "reelchemy-web",
    ...signing,
    AUTH_COOKIE_SECRET: randomBytes(32).toString("base64url"),
    WORKER_ORIGIN: "http://127.0.0.1:4100",
    WORKER_DISPATCH_KEY: randomBytes(32).toString("base64url"),
    WORKER_CALLBACK_KEY: randomBytes(32).toString("base64url"),
  };
  const added = Object.keys(wanted).filter((name) => !current[name]);
  if (added.length === 0) return { text, added };
  const kept = text
    .split(/\r?\n/)
    .filter((line) => !added.some((name) => line.trim() === `${name}=`))
    .join("\n")
    .trimEnd();
  const lines = added.map((name) => `${name}='${wanted[name]}'`);
  return { text: `${kept}\n\n${lines.join("\n")}\n`, added };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const file = path.resolve(import.meta.dirname, "../.env.local");
  if (!existsSync(file)) throw new Error("Copy .env.example to .env.local first.");
  const { text, added } = addMissing(readFileSync(file, "utf8"));
  if (added.length > 0) writeFileSync(file, text);
  console.log(added.length > 0 ? `Added ${added.join(", ")}.` : "Nothing to add.");
}
