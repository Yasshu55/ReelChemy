// Hand-written answers in each vendor's documented format, not recorded ones.
// Read on 2026-12-23, those of OpenAI and Anthropic on 2026-12-25.
export const ANSWER = '{"summary":"Bigger captions","operations":[]}';

const chat = (usage: object, extra: object = {}) => ({
  id: "chatcmpl-1",
  object: "chat.completion",
  created: 1_766_448_000,
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }],
  usage,
  ...extra,
});
const tokens = { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 };

export const ANSWERS = {
  google: chat(tokens),
  openai: chat(
    { ...tokens, completion_tokens_details: { reasoning_tokens: 0 } },
    { service_tier: "default" },
  ),
};

type ClaudeEvent = { type: string } & Record<string, unknown>;
interface ClaudeAnswer {
  /** Each is one block. Thoughts come as a block without text. */
  text?: string[];
  stop?: string | null;
  start?: object | null;
  end?: object | null;
}
export const CLAUDE_INPUT = { input_tokens: 600, cache_creation_input_tokens: 100, cache_read_input_tokens: 200 };

/** Claude's own format: an answer as a list of events. */
export const claudeEvents = ({ text = [ANSWER], stop = "end_turn", start = CLAUDE_INPUT, end = { output_tokens: 40 } }: ClaudeAnswer = {}): ClaudeEvent[] => [
  // The output at the start is only the first token.
  { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, ...(start && { usage: { ...start, output_tokens: 1 } }) } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "ping" },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "s" } },
  { type: "content_block_stop", index: 0 },
  ...text.flatMap((block, i): ClaudeEvent[] => [
    { type: "content_block_start", index: i + 1, content_block: { type: "text", text: "" } },
    ...(block.match(/[\s\S]{1,9}/g) ?? []).map((piece) => ({ type: "content_block_delta", index: i + 1, delta: { type: "text_delta", text: piece } })),
    { type: "content_block_stop", index: i + 1 },
  ]),
  { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, ...(end && { usage: end }) },
  { type: "message_stop" },
];

/** The events as they come over the wire, in pieces that respect nothing. */
export function claudeStream(events: readonly ClaudeEvent[], { size = 37, newline = "\n" } = {}): Response {
  const bytes = Buffer.from(events.map((event) => [`event: ${event.type}`, `data: ${JSON.stringify(event)}`, "", ""].join(newline)).join(""));
  const body = new ReadableStream({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(new Uint8Array(bytes.subarray(at, at + size)));
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
