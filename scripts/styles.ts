// Reads the style folders and builds the lists that the app uses (SPEC.md §4).
// `pnpm styles:check` runs it, and so do `pnpm dev` and `pnpm build`.
import { access, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ORIGINAL_STYLE, type Style, StyleBeatsSchema, StyleSchema } from "../packages/edl/src/index.ts";
import { findStyleProblems } from "../packages/remotion/src/style-check.ts";

const root = path.resolve(import.meta.dirname, "..");
export const STYLE_FOLDERS = path.join(root, "styles");
export const LISTS = path.join(root, "apps/web/src/styles");
const PREVIEWS = path.join(root, "apps/web/public/styles");

/** The rules and examples go to the AI with every plan, so they stay short. */
const MAX_GUIDE_LENGTH = 6_000;

export interface StyleFolder {
  style: Style;
  /** For the AI: STYLE.md with the beats. */
  guide: string;
}

interface Schema<T> {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}
const describe = ({ issues }: { issues: { path: PropertyKey[]; message: string }[] }) => issues.map(({ path: at, message }) => `${at.join(".") || "file"}: ${message}`);

async function readFolder(folder: string, name: string): Promise<{ found: StyleFolder | null; problems: string[] }> {
  const at = (file: string) => path.join(folder, name, file);
  const problems: string[] = [];
  const parse = async <T>(file: string, schema: Schema<T>): Promise<T | null> => {
    try {
      const result = schema.safeParse(JSON.parse(await readFile(at(file), "utf8")));
      if (result.success) return result.data;
      problems.push(...describe(result.error).map((line) => `${file}: ${line}`));
    } catch (error) {
      problems.push(error instanceof SyntaxError ? `${file} is not valid JSON` : `${file} is missing`);
    }
    return null;
  };
  const style = await parse("style.json", StyleSchema);
  const beats = await parse("beats.json", StyleBeatsSchema);
  const rules = (await readFile(at("STYLE.md"), "utf8").catch(() => "")).replaceAll("\r\n", "\n").trim();
  if (rules === "") problems.push("STYLE.md is missing or empty");
  else if (!/^## Never$/m.test(rules)) problems.push('STYLE.md needs a part "## Never"');
  await access(at("preview.jpg")).catch(() => problems.push(`preview.jpg is missing. Draw it with: pnpm styles:preview ${name}`));
  if (!style || !beats) return { found: null, problems };
  if (style.id !== name) problems.push(`style.json: the id is "${style.id}", but the folder is "${name}"`);
  problems.push(...findStyleProblems(style).map((line) => `style.json: ${line}`));
  const examples = beats.map(({ reference, from, to, said, shown }) => `- ${reference}, ${from} to ${to} s. Said: ${said}. Shown: ${shown}.`);
  const guide = [rules, ...(examples.length > 0 ? ["## What the references do", ...examples] : [])].join("\n");
  if (guide.length > MAX_GUIDE_LENGTH) problems.push(`STYLE.md and beats.json have ${guide.length} letters together, and ${MAX_GUIDE_LENGTH} at most`);
  return { found: { style, guide }, problems };
}

/** Every folder in order, the usual look first. */
export async function readStyles(folder = STYLE_FOLDERS): Promise<{ styles: StyleFolder[]; problems: string[] }> {
  const entries = await readdir(folder, { withFileTypes: true });
  const names = entries.filter((entry) => entry.isDirectory()).map(({ name }) => name).sort();
  const read = await Promise.all(names.map(async (name) => ({ name, ...(await readFolder(folder, name)) })));
  const problems = read.flatMap(({ name, problems: found }) => found.map((line) => `styles/${name}: ${line}`));
  if (!names.includes(ORIGINAL_STYLE.id)) problems.push(`styles/${ORIGINAL_STYLE.id} is missing. New videos start with it`);
  const seen = new Set<string>();
  for (const { name, found } of read) {
    const label = found?.style.name.toLowerCase();
    if (label !== undefined && seen.has(label)) problems.push(`styles/${name}: another style has this name`);
    if (label !== undefined) seen.add(label);
  }
  const styles = read.flatMap(({ found }) => found ?? []);
  styles.sort((a, b) => Number(b.style.id === ORIGINAL_STYLE.id) - Number(a.style.id === ORIGINAL_STYLE.id));
  return { styles, problems };
}

const NOTE = "// Made from the folders in styles/ by `pnpm styles:check`. Do not edit.\n";

/** The two generated files. The browser gets only the first. */
export const writeLists = (styles: readonly StyleFolder[]) => ({
  "list.ts": `${NOTE}import type { Style } from "@reelchemy/edl";\n\nexport const STYLES: readonly Style[] = ${JSON.stringify(styles.map(({ style }) => style), null, 2)};\n`,
  "guides.ts": `${NOTE}export const GUIDES: Readonly<Record<string, string>> = ${JSON.stringify(Object.fromEntries(styles.map(({ style, guide }) => [style.id, guide])), null, 2)};\n`,
});

/** Checks every folder and updates the app. Writes nothing if one is wrong. */
export async function updateStyles(): Promise<{ names: string[]; problems: string[] }> {
  const { styles, problems } = await readStyles();
  if (problems.length > 0) return { names: [], problems };
  await mkdir(LISTS, { recursive: true });
  for (const [file, text] of Object.entries(writeLists(styles))) {
    const to = path.join(LISTS, file);
    // An unchanged file would restart the development server.
    if ((await readFile(to, "utf8").catch(() => "")).replaceAll("\r\n", "\n") !== text) await writeFile(to, text);
  }
  await rm(PREVIEWS, { recursive: true, force: true });
  await mkdir(PREVIEWS, { recursive: true });
  for (const { style } of styles) await cp(path.join(STYLE_FOLDERS, style.id, "preview.jpg"), path.join(PREVIEWS, `${style.id}.jpg`));
  return { names: styles.map(({ style }) => style.name), problems };
}

if (import.meta.main) {
  const { names, problems } = await updateStyles();
  if (problems.length > 0) {
    console.error(`The styles were not updated:\n${problems.map((line) => `  - ${line}`).join("\n")}`);
    process.exitCode = 1;
  } else {
    console.log(`${names.length} styles: ${names.join(", ")}`);
  }
}
