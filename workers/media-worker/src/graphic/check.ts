// Reads the drawing that a model wrote, as a tree, and refuses everything that
// is not on the lists below (SPEC.md §7.10). The model has read text that a
// stranger may have written, so its code counts as hostile. This is the first
// of several walls: the page that runs it checks what it really draws, and has
// no network. Node.js itself never runs any of it.
import type { AnyNode, Expression, Pattern, Program } from "acorn";

/** The page has the same two lists, in packages/remotion/src/graphic/runtime.tsx. */
const IMPORTS: Record<string, readonly string[]> = {
  react: ["Fragment", "useMemo"],
  remotion: ["AbsoluteFill", "Easing", "interpolate", "interpolateColors", "random", "spring", "useCurrentFrame", "useVideoConfig"],
};
/** What is there without an import. A list names all that may be used of it. */
const GLOBALS: Record<string, readonly string[] | "whole"> = {
  Math: [
    "PI", "E", "SQRT2", "SQRT1_2", "LN2", "LN10", "abs", "acos", "asin", "atan", "atan2", "cbrt", "ceil", "cos", "exp", "floor", "hypot",
    "log", "log10", "log2", "max", "min", "pow", "round", "sign", "sin", "sqrt", "tan", "tanh", "trunc",
  ],
  Object: ["keys", "values", "entries"],
  Number: "whole",
  String: "whole",
  Boolean: "whole",
  Array: "whole",
  Map: "whole",
  Set: "whole",
  parseInt: "whole",
  parseFloat: "whole",
  isNaN: "whole",
  isFinite: "whole",
  undefined: "whole",
  NaN: "whole",
  Infinity: "whole",
};
const CONSTRUCTORS = ["Array", "Map", "Set"];

/** Refused wherever they stand, also as a name of the drawing's own. */
const FORBIDDEN = new Set([
  // Running text as code, and ways to it.
  "eval", "Function", "constructor", "prototype", "__proto__", "__defineGetter__", "__defineSetter__", "__lookupGetter__", "__lookupSetter__",
  "arguments", "caller", "callee", "Reflect", "Proxy", "Symbol", "WebAssembly", "require", "module", "exports", "process", "importScripts",
  // The network.
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "RTCPeerConnection", "webkitRTCPeerConnection", "sendBeacon", "postMessage",
  "Worker", "SharedWorker", "ServiceWorker", "BroadcastChannel", "MessageChannel", "Request", "Image", "Audio",
  // The page, and what it remembers.
  "window", "document", "globalThis", "self", "frames", "opener", "navigator", "localStorage", "sessionStorage", "indexedDB", "caches", "cookieStore",
  "ownerDocument", "defaultView", "contentWindow", "contentDocument", "innerHTML", "outerHTML", "dangerouslySetInnerHTML", "srcdoc", "srcDoc",
  // Time and chance. A frame must look the same whenever it is drawn.
  "Date", "performance", "setTimeout", "setInterval", "setImmediate", "requestAnimationFrame", "requestIdleCallback", "queueMicrotask", "crypto",
  // React's own marks.
  "$$typeof", "_owner", "_store", "ref",
]);

/** What JSX and square brackets are compiled to. See compile.ts. */
export const DRAW = "__draw";
export const FRAGMENT = "__Fragment";
export const AT = "__at";

const PLAIN = new Set([
  "Program", "BlockStatement", "ExpressionStatement", "EmptyStatement", "ReturnStatement", "IfStatement", "SwitchStatement", "SwitchCase", "BreakStatement",
  "ContinueStatement", "ForStatement", "ForOfStatement", "WhileStatement", "DoWhileStatement", "VariableDeclaration", "VariableDeclarator", "FunctionDeclaration",
  "FunctionExpression", "ArrowFunctionExpression", "ArrayExpression", "ObjectExpression", "Property", "SpreadElement", "RestElement", "ArrayPattern", "ObjectPattern",
  "AssignmentPattern", "AssignmentExpression", "BinaryExpression", "LogicalExpression", "UnaryExpression", "UpdateExpression", "ConditionalExpression",
  "SequenceExpression", "CallExpression", "NewExpression", "MemberExpression", "ChainExpression", "TemplateLiteral", "TemplateElement", "Literal", "Identifier",
  "ImportDeclaration", "ImportSpecifier", "ExportDefaultDeclaration", "ExportNamedDeclaration", "ExportSpecifier",
]);
const OPERATORS = new Set(["delete", "void", "in", "instanceof"]);
const SVG = "http://www.w3.org/2000/svg";
const BAD_TEXT = /https?:|(java|vb)script:|data:|@import|<\s*(script|iframe|object|embed)|url\(\s*(?!["']?(#|$)|$)/i;

type Scope = { names: Set<string>; above: Scope | null };
const knows = (scope: Scope | null, name: string): boolean => scope !== null && (scope.names.has(name) || knows(scope.above, name));

/** The names that a pattern declares. */
function namesIn(pattern: Pattern): string[] {
  switch (pattern.type) {
    case "Identifier":
      return [pattern.name];
    case "ObjectPattern":
      return pattern.properties.flatMap((one) => namesIn(one.type === "RestElement" ? one.argument : one.value));
    case "ArrayPattern":
      return pattern.elements.flatMap((one) => (one ? namesIn(one) : []));
    case "AssignmentPattern":
      return namesIn(pattern.left);
    case "RestElement":
      return namesIn(pattern.argument);
    case "MemberExpression":
      return [];
  }
}

/** The names that a list of statements declares, wherever they stand in it. */
const declaredBy = (statements: readonly AnyNode[]): string[] =>
  statements.flatMap((one): string[] => {
    if (one.type === "VariableDeclaration") return one.declarations.flatMap(({ id }) => namesIn(id));
    if (one.type === "FunctionDeclaration") return one.id ? [one.id.name] : [];
    if (one.type === "ImportDeclaration") return one.specifiers.map(({ local }) => local.name);
    return one.type === "ExportDefaultDeclaration" && one.declaration.type === "FunctionDeclaration" && one.declaration.id ? [one.declaration.id.name] : [];
  });

const isNode = (value: unknown): value is AnyNode => typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
const childrenOf = (node: AnyNode): AnyNode[] => Object.values(node).flatMap((value: unknown) => (Array.isArray(value) ? value : [value])).filter(isNode);

/**
 * @param isFinal the code as it will run: every square bracket holds a number
 * or goes through the check of the page
 * @returns what is wrong, in words that help a model to do better
 */
export function findProblems(program: Program, code: string, isFinal: boolean): string[] {
  const problems = new Set<string>();
  const refuse = (node: AnyNode, reason: string) => {
    if (problems.size < 8) problems.add(`${reason}: ${code.slice(node.start, Math.min(node.end, node.start + 60)).replace(/\s+/g, " ")}`);
  };

  /** A name in any place. */
  const checkName = (node: AnyNode, name: string) => {
    if (FORBIDDEN.has(name)) refuse(node, `"${name}" is not allowed`);
    else if (name.startsWith("__")) refuse(node, "names that begin with two underscores are not allowed");
  };
  const checkUse = (node: AnyNode & { type: "Identifier" }, scope: Scope, isObject = false) => {
    checkName(node, node.name);
    if (knows(scope, node.name)) return;
    const known = Object.hasOwn(GLOBALS, node.name) ? GLOBALS[node.name] : undefined;
    if (!known) refuse(node, `"${node.name}" does not exist here. Only the props, the allowed imports and plain JavaScript do`);
    else if (known !== "whole" && !isObject) refuse(node, `"${node.name}" can only be used as in ${node.name}.${known.at(-1)}`);
  };
  const declare = (pattern: Pattern, scope: Scope) => {
    for (const name of namesIn(pattern)) {
      checkName(pattern, name);
      if (Object.hasOwn(GLOBALS, name)) refuse(pattern, `"${name}" already exists`);
      scope.names.add(name);
    }
  };
  const open = (above: Scope | null, statements: readonly AnyNode[] = []): Scope => {
    const names = declaredBy(statements);
    names.filter((name) => Object.hasOwn(GLOBALS, name)).forEach((name) => refuse(statements[0]!, `"${name}" already exists`));
    return { names: new Set(names), above };
  };

  const visitFunction = (node: AnyNode & { type: "FunctionDeclaration" | "FunctionExpression" | "ArrowFunctionExpression" }, scope: Scope) => {
    if (node.async || node.generator) refuse(node, "a drawing cannot wait for anything");
    const inner = open(scope);
    if (node.id) checkName(node, node.id.name);
    if (node.type === "FunctionExpression" && node.id) inner.names.add(node.id.name);
    node.params.forEach((one) => declare(one, inner));
    node.params.forEach((one) => visit(one, inner));
    visit(node.body, inner);
  };

  const visit = (node: AnyNode, scope: Scope): void => {
    if (!PLAIN.has(node.type)) return refuse(node, `${node.type} is not allowed`);
    switch (node.type) {
      case "Program":
        return node.body.forEach((one) => visitTop(one, scope));
      case "BlockStatement": {
        const inner = open(scope, node.body);
        return node.body.forEach((one) => visit(one, inner));
      }
      case "SwitchStatement": {
        visit(node.discriminant, scope);
        const inner = open(scope, node.cases.flatMap(({ consequent }) => consequent));
        return node.cases.forEach((one) => childrenOf(one).forEach((child) => visit(child, inner)));
      }
      case "ForStatement":
      case "ForOfStatement": {
        const head = node.type === "ForStatement" ? node.init : node.left;
        const inner = open(scope, head ? [head] : []);
        if (node.type === "ForOfStatement" && node.await) refuse(node, "a drawing cannot wait for anything");
        return childrenOf(node).forEach((one) => visit(one, inner));
      }
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        return visitFunction(node, scope);
      case "VariableDeclaration":
        if (node.kind !== "const" && node.kind !== "let" && scope.above) refuse(node, "use const or let");
        return node.declarations.forEach((one) => visit(one, scope));
      case "Identifier":
        return checkUse(node, scope);
      case "Literal": {
        if (node.bigint) refuse(node, "write a plain number");
        if (typeof node.value === "string" && node.value !== SVG && BAD_TEXT.test(node.value)) refuse(node, "addresses are not allowed. Only url(#id) of this drawing is");
        return;
      }
      case "TemplateElement":
        if (BAD_TEXT.test(node.value.cooked ?? "")) refuse(node, "addresses are not allowed. Only url(#id) of this drawing is");
        return;
      case "UnaryExpression":
      case "BinaryExpression":
        if (OPERATORS.has(node.operator)) refuse(node, `"${node.operator}" is not allowed`);
        return childrenOf(node).forEach((one) => visit(one, scope));
      case "AssignmentExpression":
      case "UpdateExpression": {
        const target = node.type === "AssignmentExpression" ? node.left : node.argument;
        for (const name of target.type === "MemberExpression" ? [] : namesIn(target as Pattern)) {
          if (!knows(scope, name)) refuse(node, `"${name}" cannot be changed`);
        }
        return childrenOf(node).forEach((one) => visit(one, scope));
      }
      case "Property": {
        if (node.kind !== "init" || node.method) refuse(node, "write a function as name: () => ...");
        if (node.computed) refuse(node, "a computed name is not allowed");
        else if (node.key.type === "Identifier") checkName(node, node.key.name);
        else if (node.key.type === "Literal") checkName(node, String(node.key.value));
        else refuse(node, "this name is not allowed");
        return visit(node.value, scope);
      }
      case "MemberExpression": {
        if (node.object.type === "Super" || node.property.type === "PrivateIdentifier") return refuse(node, "this is not allowed");
        const isGlobal = node.object.type === "Identifier" && !knows(scope, node.object.name);
        if (node.object.type === "Identifier") checkUse(node.object, scope, true);
        else visit(node.object, scope);
        if (node.computed) {
          if (isGlobal) return refuse(node, "a computed name is not allowed");
          return visitIndex(node.property, scope);
        }
        if (node.property.type !== "Identifier") return refuse(node, "this name is not allowed");
        checkName(node, node.property.name);
        if (isGlobal && node.object.type === "Identifier") {
          const known = GLOBALS[node.object.name];
          if (Array.isArray(known) && !known.includes(node.property.name)) refuse(node, `use only these of ${node.object.name}: ${known.join(", ")}`);
        }
        return;
      }
      case "NewExpression":
        if (node.callee.type !== "Identifier" || !CONSTRUCTORS.includes(node.callee.name)) refuse(node, `"new" is only for ${CONSTRUCTORS.join(", ")}`);
        return childrenOf(node).forEach((one) => visit(one, scope));
      case "CallExpression": {
        const { callee, arguments: given } = node;
        if (callee.type === "Super") return refuse(node, "this is not allowed");
        if (callee.type !== "Identifier" || callee.name !== DRAW) visit(callee, scope);
        given.forEach((one, index) => {
          const isFragment = index === 0 && callee.type === "Identifier" && callee.name === DRAW && one.type === "Identifier" && one.name === FRAGMENT;
          if (!isFragment) visit(one, scope);
        });
        return;
      }
      case "ImportDeclaration":
      case "ExportDefaultDeclaration":
      case "ExportNamedDeclaration":
        return refuse(node, "imports and exports stand at the top");
      default:
        return childrenOf(node).forEach((one) => visit(one, scope));
    }
  };

  /** What stands in square brackets. */
  const visitIndex = (index: Expression, scope: Scope) => {
    if (index.type === "Literal" && typeof index.value === "number") return;
    if (index.type === "Literal") return refuse(index, "only numbers may stand in square brackets");
    if (!isFinal) return visit(index, scope);
    const isChecked = index.type === "CallExpression" && index.callee.type === "Identifier" && index.callee.name === AT && index.arguments.length === 1;
    if (!isChecked) return refuse(index, "only numbers may stand in square brackets");
    index.arguments.forEach((one) => visit(one, scope));
  };

  let exported = 0;
  const visitTop = (node: AnyNode, scope: Scope): void => {
    if (node.type === "ImportDeclaration") {
      const { source, specifiers } = node;
      const allowed = typeof source.value === "string" && Object.hasOwn(IMPORTS, source.value) ? IMPORTS[source.value]! : null;
      if (!allowed) return refuse(node, "only react and remotion can be imported");
      if (specifiers.length === 0) return refuse(node, "this import is not allowed");
      for (const one of specifiers) {
        const name = one.type === "ImportSpecifier" && one.imported.type === "Identifier" ? one.imported.name : null;
        if (name === null || !allowed.includes(name)) refuse(node, `import only these by name from ${String(source.value)}: ${allowed.join(", ")}`);
        checkName(node, one.local.name);
      }
    } else if (node.type === "ExportDefaultDeclaration") {
      exported += 1;
      if (node.declaration.type === "ClassDeclaration") return refuse(node, "write the component as a function");
      visit(node.declaration, scope);
    } else if (node.type === "ExportNamedDeclaration") {
      const [only] = node.specifiers;
      const isDefault = node.specifiers.length === 1 && only?.exported.type === "Identifier" && only.exported.name === "default" && only.local.type === "Identifier";
      if (node.source || node.declaration || !isDefault) return refuse(node, "export only the component, as default");
      exported += 1;
      if (only.local.type === "Identifier") checkUse(only.local, scope);
    } else visit(node, scope);
  };

  const top = open(null, program.body);
  top.names.forEach((name) => checkName(program.body[0]!, name));
  visit(program, top);
  if (exported !== 1) problems.add("export exactly one component, as default");
  return [...problems];
}
