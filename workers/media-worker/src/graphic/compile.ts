// Turns the drawing of a model into the one script that its page loads
// (SPEC.md §7.10). esbuild only translates the text: it gets no path, so it
// opens no file, and nothing here ever runs the code.
import { type AnyNode, parse, type Program } from "acorn";
import { transform } from "esbuild";
import { AT, DRAW, findProblems, FRAGMENT } from "./check.ts";

/** A good drawing needs a third of this. */
export const MAX_SOURCE_LENGTH = 24_000;
const MAX_CODE_LENGTH = 200_000;

export type Compiled = { ok: true; script: string } | { ok: false; code: "compile" | "refused"; problems: string[] };
const refused = (...problems: string[]): Compiled => ({ ok: false, code: "refused", problems });

const read = (code: string): Program => parse(code, { ecmaVersion: 2022, sourceType: "module" });
const isNode = (value: unknown): value is AnyNode => typeof value === "object" && value !== null && "type" in value;
function* everyNode(node: AnyNode): Generator<AnyNode> {
  yield node;
  for (const value of Object.values(node) as unknown[]) {
    for (const one of Array.isArray(value) ? value : [value]) if (isNode(one)) yield* everyNode(one);
  }
}

/** Replaces parts of a text. None may overlap another. */
function rewrite(code: string, changes: readonly { start: number; end: number; text: string }[]): string {
  let result = "";
  let at = 0;
  for (const { start, end, text } of [...changes].sort((a, b) => a.start - b.start || a.end - b.end)) {
    result += code.slice(at, start) + text;
    at = end;
  }
  return result + code.slice(at);
}

/** Lets the page look at everything in square brackets that is not a plain number. */
const guardIndexes = (code: string, program: Program) =>
  rewrite(code, [...everyNode(program)].flatMap((node) => {
    if (node.type !== "MemberExpression" || !node.computed || node.property.type === "Literal") return [];
    const { start, end } = node.property;
    return [{ start, end: start, text: `${AT}((` }, { start: end, end, text: "))" }];
  }));

/** The checked module as a function of what it imports. */
function wrap(code: string, program: Program): string {
  const names: string[] = [];
  const changes = program.body.flatMap((node) => {
    if (node.type === "ImportDeclaration") {
      const taken = node.specifiers.map((one) => `${one.type === "ImportSpecifier" && one.imported.type === "Identifier" ? one.imported.name : ""}: ${one.local.name}`);
      return [{ start: node.start, end: node.end, text: `const { ${taken.join(", ")} } = __from.${String(node.source.value)};` }];
    }
    if (node.type === "ExportNamedDeclaration") {
      const { local } = node.specifiers[0]!;
      names.push(local.type === "Identifier" ? local.name : "");
      return [{ start: node.start, end: node.end, text: "" }];
    }
    if (node.type !== "ExportDefaultDeclaration") return [];
    const { declaration } = node;
    const name = declaration.type === "FunctionDeclaration" ? declaration.id?.name : undefined;
    names.push(name ?? "__made");
    return [{ start: node.start, end: declaration.start, text: name ? "" : "const __made = " }];
  });
  return `__drawing(function (${DRAW}, ${FRAGMENT}, ${AT}, __from) {\n"use strict";\n${rewrite(code, changes)}\nreturn ${names[0]};\n});\n`;
}

export async function compileGraphic(source: string): Promise<Compiled> {
  if (source.length > MAX_SOURCE_LENGTH) return refused(`the code is longer than ${MAX_SOURCE_LENGTH} characters`);
  let code: string;
  try {
    ({ code } = await transform(source, {
      loader: "tsx", format: "esm", target: "es2022", charset: "utf8", legalComments: "none", logLevel: "silent",
      jsx: "transform", jsxFactory: DRAW, jsxFragment: FRAGMENT, tsconfigRaw: "{}",
    }));
  } catch (error) {
    const errors = (error as { errors?: { text: string; location: { line: number; lineText: string } | null }[] }).errors ?? [];
    const problems = errors.slice(0, 5).map(({ text, location }) => `${text}${location ? ` (line ${location.line}: ${location.lineText.trim().slice(0, 80)})` : ""}`);
    return { ok: false, code: "compile", problems: problems.length > 0 ? problems : ["the code cannot be compiled"] };
  }
  if (code.length > MAX_CODE_LENGTH) return refused("the code is too long");
  try {
    const first = read(code);
    const problems = findProblems(first, code, false);
    if (problems.length > 0) return refused(...problems);
    // The tree that counts is the one of the code that will run.
    const guarded = guardIndexes(code, first);
    const last = read(guarded);
    const left = findProblems(last, guarded, true);
    return left.length > 0 ? refused(...left) : { ok: true, script: wrap(guarded, last) };
  } catch {
    // Nested so deeply that it cannot be read.
    return refused("the code cannot be read");
  }
}
