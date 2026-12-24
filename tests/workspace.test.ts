import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
const members = [
  "apps/web",
  "packages/editorial",
  "packages/edl",
  "packages/remotion",
  "workers/media-worker",
];

interface Manifest {
  name: string;
  packageManager?: string;
  engines?: Record<string, string>;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

function manifest(dir: string): Manifest {
  return JSON.parse(
    readFileSync(path.join(root, dir, "package.json"), "utf8"),
  ) as Manifest;
}

function sources(dir: string): string[] {
  return readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
    .map((file) => path.join(root, dir, file));
}

function importsOf(source: string): string[] {
  return ts
    .preProcessFile(source, true, true)
    .importedFiles.map((entry) => entry.fileName);
}

const builtins = new Set(builtinModules);
function isNodeOnly(specifier: string): boolean {
  if (specifier.startsWith("node:")) return true;
  if (specifier === "@remotion/renderer") return true;
  return builtins.has(specifier.split("/")[0] ?? specifier);
}

describe("workspace", () => {
  it("contains exactly the five planned packages", () => {
    const found = ["apps", "packages", "workers"].flatMap((group) =>
      readdirSync(path.join(root, group))
        .map((name) => `${group}/${name}`)
        .filter((dir) => existsSync(path.join(root, dir, "package.json"))),
    );
    expect(found.sort()).toEqual(members);
    expect(members.map((dir) => manifest(dir).name)).toEqual([
      "@reelchemy/web",
      "@reelchemy/editorial",
      "@reelchemy/edl",
      "@reelchemy/remotion",
      "@reelchemy/media-worker",
    ]);
  });

  it("pins Node 22 and pnpm, and wires the root scripts", () => {
    const pkg = manifest(".");
    expect(pkg.engines?.node).toMatch(/^>=22\.\d+\.\d+ <23$/);
    expect(pkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(pkg.scripts).toMatchObject({
      test: "vitest run",
      "test:e2e": "playwright test",
      typecheck: expect.stringContaining("tsc"),
    });
    for (const dir of members) {
      expect(manifest(dir).scripts?.typecheck, dir).toBeDefined();
    }
  });

  it("allows only zod as an EDL runtime dependency", () => {
    const edl = manifest("packages/edl");
    expect(Object.keys(edl.dependencies ?? {})).toEqual(["zod"]);
    expect(edl.peerDependencies).toBeUndefined();
    expect(edl.optionalDependencies).toBeUndefined();
  });

  it("detects Node-only specifiers", () => {
    const found = importsOf(
      `import fs from "fs"; export * from "node:path"; await import("fs/promises"); const c = require("child_process");`,
    );
    expect(found).toHaveLength(4);
    expect(found.every(isNodeOnly)).toBe(true);
    expect(["zod", "react", "remotion", "./schema.ts"].some(isNodeOnly)).toBe(
      false,
    );
  });

  it.each(["packages/edl/src", "packages/remotion/src"])(
    "keeps %s free of Node-only imports",
    (dir) => {
      const files = sources(dir);
      expect(files.length).toBeGreaterThan(0);
      const offenders = files.flatMap((file) =>
        importsOf(readFileSync(file, "utf8"))
          .filter(isNodeOnly)
          .map((specifier) => `${path.relative(root, file)}: ${specifier}`),
      );
      expect(offenders).toEqual([]);
    },
  );

  it("uses one exact version for every Remotion package", () => {
    const catalog = readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8");
    const versions = [
      ...catalog.matchAll(/^ {2}"?(@remotion\/[\w-]+|remotion)"?: (\S+)$/gm),
    ].map((match) => match[2]);
    expect(versions.length).toBeGreaterThanOrEqual(3);
    expect(new Set(versions).size).toBe(1);
    expect(versions[0]).toMatch(/^\d+\.\d+\.\d+$/);

    for (const dir of members) {
      const pkg = manifest(dir);
      const all = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const [name, range] of Object.entries(all)) {
        if (name === "remotion" || name.startsWith("@remotion/")) {
          expect(range, `${dir} ${name}`).toBe("catalog:");
        }
      }
    }
  });

  it("compiles strictly and holds no JavaScript of our own", () => {
    const read = (file: string) =>
      ts.readConfigFile(path.join(root, file), ts.sys.readFile).config as {
        extends?: string;
        compilerOptions?: Record<string, unknown>;
      };
    expect(read("tsconfig.base.json").compilerOptions?.strict).toBe(true);
    for (const dir of members) {
      const config = read(`${dir}/tsconfig.json`);
      expect(config.extends, dir).toBe("../../tsconfig.base.json");
      expect(config.compilerOptions?.strict, dir).toBeUndefined();
    }
    const patterns = ["*.js", "*.mjs", "*.cjs", "*.jsx"];
    const found = execFileSync(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...patterns],
      { cwd: root, encoding: "utf8", windowsHide: true },
    );
    expect(found).toBe("");
  });
});
