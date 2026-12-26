import { expect, it } from "vitest";
import { findProblems, MAX_GZIP_BYTES, secretsOf } from "../scripts/check-bundle.ts";

const own = Array.from({ length: 20 }, (_, i) => ({ file: `apps/web/src/lib/${i}.ts`, content: "" }));
const good = { sources: own, files: [{ name: "worker.js", text: "ok" }], secrets: {}, gzipBytes: 1 };
const withSource = (file: string, content = "") => ({ ...good, sources: [...own, { file, content }] });

it("accepts a clean bundle", () => {
  expect(findProblems(good)).toEqual([]);
  // Next.js mentions this for development. It is a package, not our code.
  const next = "node_modules/.pnpm/next@16_@playwright+test@1/node_modules/next/dist/x.js";
  expect(findProblems(withSource(next, 'require("child_process")'))).toEqual([]);
});

it.each([
  ["workers/media-worker/src/probe.ts", "", "must not be on the server: workers/"],
  ["apps/web/tests/pglite.ts", "", "must not be on the server: apps/web/tests"],
  ["node_modules/.pnpm/@remotion+renderer@4/node_modules/@remotion/renderer/dist/x.js", "", "@remotion/renderer"],
  ["node_modules/.pnpm/execa@5/node_modules/execa/index.js", "", "execa"],
  ["node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js", "", "server: esbuild"],
  ["node_modules/.pnpm/acorn@8.19.2/node_modules/acorn/dist/acorn.js", "", "server: acorn"],
  ["node_modules/pg/lib/index.js", "", "server: pg"],
  ["apps/web/src/lib/x.ts", 'import { spawn } from "node:child_process";', "starts programs: apps/web/src/lib/x.ts"],
])("refuses %s", (file, content, problem) => {
  expect(findProblems(withSource(file, content))).toEqual([expect.stringContaining(problem)]);
});

it("refuses a secret without repeating it, tool commands and too much code", () => {
  const secrets = secretsOf({ API_KEY: "very-secret-value", LLM_MODEL: "claude-sonnet-5-6", EMPTY: "" });
  const problems = findProblems({
    ...good,
    files: [{ name: "worker.js", text: 'x="very-secret-value";y="claude-sonnet-5-6";z="ffprobe"' }],
    secrets,
    gzipBytes: MAX_GZIP_BYTES + 1,
  });
  expect(problems).toEqual([
    'worker.js contains "ffprobe"',
    "worker.js contains the value of API_KEY",
    "3073 KiB compressed, above 3072 KiB",
  ]);
});

it("does not pass when it cannot see our code", () => {
  expect(findProblems({ ...good, sources: [] })).toEqual([expect.stringContaining("not reliable")]);
});
