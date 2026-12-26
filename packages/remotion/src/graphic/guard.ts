import { Fragment, createElement, isValidElement, type ComponentType, type ReactElement, type ReactNode } from "react";

/*
 * The last check inside the page of a drawing (SPEC.md §7.10). The worker has
 * read the code already. This looks at what the code really draws, so that no
 * tag, attribute or style that was put together at run time gets through.
 */

const TAGS = new Set([
  "div", "span", "p", "strong", "em", "b", "i", "br",
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "textPath",
  "defs", "symbol", "use", "linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern", "marker",
  "filter", "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite", "feDropShadow", "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR",
  "feGaussianBlur", "feMerge", "feMergeNode", "feMorphology", "feOffset", "feTurbulence",
]);
const PROPS = /^(on.*|ref|is|src.*|action|formaction|dangerouslysetinnerhtml|contenteditable|autofocus|nonce|xmlnsxlink)$/i;
/** Time runs with the frames only, or two drawings of one frame would differ. */
const STYLES = /^(animation|transition|behavior|content$|src$|mozbinding)/i;
const LOCAL = /^#[\w-]+$/;

class Refused extends Error {}
const refuse = (what: string): never => {
  throw new Refused(what);
};

/** Text in an attribute or a style. A backslash could hide a name from this check. */
function checkText(name: string, value: string): void {
  const rest = value.replace(/url\(\s*["']?#[\w-]+["']?\s*\)/gi, "");
  if (/\\|url\(|image(-set)?\(|src\(|cross-fade\(|element\(|expression\(|@import|\/\/|(java|vb)script:|data:|https?:/i.test(rest)) refuse(`"${name}" has a value that is not allowed. Only url(#id) of this drawing is`);
}

function checkValue(name: string, value: unknown): void {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") return;
  if (typeof value !== "string") return refuse(`"${name}" must be a text or a number`);
  checkText(name, value);
}

function checkProps(tag: string, props: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(props)) {
    if (name === "children" || name === "key") continue;
    if (PROPS.test(name)) refuse(`the attribute "${name}" is not allowed`);
    else if (/href$/i.test(name)) {
      if (typeof value !== "string" || !LOCAL.test(value)) refuse(`"${name}" may only name an id of this drawing, such as "#a"`);
    } else if (name === "style") {
      if (value === undefined || value === null) continue;
      if (typeof value !== "object" || Array.isArray(value)) refuse("style must be an object");
      for (const [style, one] of Object.entries(value as object)) {
        if (STYLES.test(style)) refuse(`the style "${style}" is not allowed. Work everything out from the frame`);
        checkValue(style, one);
      }
    } else if (name === "xmlns") continue;
    else if (/^aria-|^data-/.test(name) || /^[a-zA-Z][\w-]*$/.test(name)) checkValue(name, value);
    else refuse(`<${tag}> has an attribute that is not allowed`);
  }
}

/** Elements that this module made. Anything else that looks like one was built by hand. */
const made = new WeakSet<object>();
const MAX_DEPTH = 40;

/** The same content if it is allowed. Lists are copied, so that nothing can be put into them later. */
function safeNode(node: unknown, depth = 0): ReactNode {
  if (node === null || node === undefined || typeof node === "boolean" || typeof node === "number" || typeof node === "string") return node;
  if (depth > MAX_DEPTH) return refuse("the drawing is nested too deeply");
  if (Array.isArray(node)) return Object.freeze(Array.from(node, (one) => safeNode(one, depth + 1))) as ReactNode;
  if (typeof node !== "object" || !made.has(node) || !isValidElement(node)) return refuse("only JSX, texts and numbers can be drawn");
  return node;
}

type Component = (props: Record<string, unknown>) => ReactNode;
const checked = new WeakMap<Component, Component>();
/** The same component, whose result is checked before React sees it. */
function withCheck(component: Component): Component {
  const known = checked.get(component);
  if (known) return known;
  const safe: Component = (props) => safeNode(component(props));
  checked.set(component, safe);
  return safe;
}

/** What every JSX tag of a drawing is compiled to. */
export function drawElement(type: unknown, given: unknown, ...inside: unknown[]): ReactNode {
  // Copies, so that nothing can change after the check.
  const props: Record<string, unknown> = { ...(given as object | null) };
  const children = inside.map((one) => safeNode(one));
  if ("children" in props) props.children = safeNode(props.children);
  let element: ReactElement;
  if (type === Fragment) element = createElement(Fragment, { key: props.key as string }, ...children);
  else if (typeof type === "string") {
    if (!TAGS.has(type)) return refuse(`<${type.slice(0, 30)}> is not allowed`);
    if (typeof props.style === "object" && props.style && !Array.isArray(props.style)) props.style = Object.freeze({ ...props.style });
    checkProps(type, props);
    element = createElement(type, props, ...children);
  } else if (typeof type === "function") {
    if ("ref" in props) refuse('the attribute "ref" is not allowed');
    element = createElement(withCheck(type as Component) as ComponentType, props, ...children);
  } else return refuse("this is not a component");
  made.add(element);
  Object.freeze(element.props);
  return Object.freeze(element);
}
