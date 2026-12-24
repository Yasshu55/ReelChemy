/** Reads the one JSON object of an answer. Some models wrap it in a code block or a sentence. */
export function parseJson(text: string): unknown {
  const body = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
