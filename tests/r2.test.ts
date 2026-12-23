import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, presign, presignUpload } from "../apps/web/src/lib/r2.ts";

const settings = {
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_ACCESS_KEY_ID: "b".repeat(32),
  R2_SECRET_ACCESS_KEY: "c".repeat(64),
  R2_BUCKET: "reelchemy-test",
};
const upload = {
  key: "raw/user/project.mp4",
  contentType: "video/mp4",
  contentLength: 1_234,
};

/** Recomputes the SigV4 query signature from the AWS specification. */
function expectedSignature(
  method: string,
  url: URL,
  headers: Record<string, string>,
): string {
  const query = [...url.searchParams]
    .filter(([name]) => name !== "X-Amz-Signature")
    .map((pair) => pair.map(encodeURIComponent).join("="))
    .sort()
    .join("&");
  const all = Object.entries({ ...headers, host: url.host }).sort(([a], [b]) =>
    a < b ? -1 : 1,
  );
  const canonical = [
    method,
    url.pathname,
    query,
    ...all.map(([name, value]) => `${name}:${value}`),
    "",
    all.map(([name]) => name).join(";"),
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const time = url.searchParams.get("X-Amz-Date") ?? "";
  const scope = [time.slice(0, 8), "auto", "s3", "aws4_request"];
  const text = [
    "AWS4-HMAC-SHA256",
    time,
    scope.join("/"),
    createHash("sha256").update(canonical).digest("hex"),
  ].join("\n");
  let key: Buffer = Buffer.from(`AWS4${settings.R2_SECRET_ACCESS_KEY}`);
  for (const part of scope) key = createHmac("sha256", key).update(part).digest();
  return createHmac("sha256", key).update(text).digest("hex");
}

describe("presigned URLs", () => {
  it("signs the exact upload size and type for ten minutes", async () => {
    const url = new URL(await presignUpload(settings, upload));
    expect(url.origin).toBe(
      `https://${settings.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    );
    expect(url.pathname).toBe("/reelchemy-test/raw/user/project.mp4");
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host",
    );
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    const headers = { "content-length": "1234", "content-type": "video/mp4" };
    const signature = url.searchParams.get("X-Amz-Signature");
    expect(signature).toBe(expectedSignature("PUT", url, headers));
    expect(signature).not.toBe(
      expectedSignature("PUT", url, { ...headers, "content-length": "1235" }),
    );
    expect(url.href).not.toContain(settings.R2_SECRET_ACCESS_KEY);
  });

  it("binds a read to its method and to a verified ETag", async () => {
    const options = {
      key: upload.key,
      expiresInSeconds: 60,
      headers: { "if-match": '"abc"' },
    };
    const url = new URL(await presign(settings, { method: "GET", ...options }));
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host;if-match");
    const signature = url.searchParams.get("X-Amz-Signature");
    expect(signature).toBe(expectedSignature("GET", url, options.headers));
    expect(signature).not.toBe(expectedSignature("HEAD", url, options.headers));
  });

  it("rejects sizes outside 1 to 100 MiB", async () => {
    for (const contentLength of [0, -1, 1.5, Number.NaN, MAX_UPLOAD_BYTES + 1]) {
      await expect(
        presignUpload(settings, { ...upload, contentLength }),
      ).rejects.toThrow(RangeError);
    }
    await expect(
      presignUpload(settings, { ...upload, contentLength: MAX_UPLOAD_BYTES }),
    ).resolves.toContain("X-Amz-Signature");
  });

  it("rejects keys that could resolve elsewhere, and bad lifetimes", async () => {
    for (const key of ["", "/a", "a//b", "raw/../derived/x", "./a", "a/"]) {
      await expect(presignUpload(settings, { ...upload, key })).rejects.toThrow(
        "invalid object key",
      );
    }
    for (const expiresInSeconds of [0, 1.5, 604_801]) {
      await expect(
        presign(settings, { method: "GET", key: "a", expiresInSeconds }),
      ).rejects.toThrow("invalid URL lifetime");
    }
  });
});

describe("bucket policies", () => {
  const read = (name: string): unknown =>
    JSON.parse(
      readFileSync(
        path.resolve(import.meta.dirname, "../infra/r2", name),
        "utf8",
      ),
    );

  it("allows only the exact local origin and needed methods", () => {
    expect(read("cors.json")).toMatchObject({
      rules: [
        {
          allowed: {
            origins: ["http://localhost:3000"],
            methods: ["PUT", "GET", "HEAD"],
            headers: ["Content-Type", "Range", "If-Range"],
          },
          exposeHeaders: [
            "ETag",
            "Accept-Ranges",
            "Content-Range",
            "Content-Length",
          ],
          maxAgeSeconds: 600,
        },
      ],
    });
  });

  it("expires raw and derived media together after seven days", () => {
    const { rules } = read("lifecycle.json") as {
      rules: { conditions: { prefix: string } }[];
    };
    const expiry = {
      enabled: true,
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 604_800 } },
    };
    for (const prefix of ["raw/", "derived/"]) {
      expect(rules.find((r) => r.conditions.prefix === prefix)).toMatchObject(
        expiry,
      );
    }
  });
});
