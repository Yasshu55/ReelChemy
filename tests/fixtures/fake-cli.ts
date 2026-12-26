// Stands in for Claude Code. The model name picks what it does. The event
// format was copied from version 2.1.331 while signed out, and the events of the
// stream from 2.1.358.
import { readdirSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const after = (name: string) => args[args.indexOf(name) + 1] ?? "";
const mode = after("--model");
const stdin = readFileSync(0, "utf8");
const print = (event: object) => process.stdout.write(`${JSON.stringify(event)}\n`);

const init = { type: "system", subtype: "init", tools: [], mcp_servers: [], skills: [] };
const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  stop_reason: "end_turn",
  total_cost_usd: 0.002,
  usage: {
    input_tokens: 10,
    cache_creation_input_tokens: 200,
    cache_read_input_tokens: 3_000,
    output_tokens: 40,
    output_tokens_details: { thinking_tokens: 5 },
  },
};
const { output_tokens: _, output_tokens_details: __, ...input } = result.usage;
/** The first and the last event of one answer in the stream. */
const begin = { type: "stream_event", event: { type: "message_start", message: { usage: { ...input, output_tokens: 1 } } } };
const end = (stop_reason: string) => ({
  type: "stream_event",
  event: { type: "message_delta", delta: { stop_reason }, usage: { output_tokens: 32_000, output_tokens_details: { thinking_tokens: 7 } } },
});
const saw = () =>
  JSON.stringify({
    args,
    stdin,
    system: readFileSync(after("--system-prompt-file"), "utf8"),
    systemFile: after("--system-prompt-file"),
    cwd: process.cwd(),
    files: readdirSync("."),
    env: process.env,
  });
const refuse = (error: string) => {
  print(init);
  print({ type: "assistant", error, message: {} });
  print({ ...result, is_error: true, result: "Private words", stop_reason: "stop_sequence" });
  process.exitCode = 1;
};

const modes: Record<string, () => void> = {
  echo: () => [init, { ...result, result: saw() }].forEach(print),
  fenced: () => [init, { ...result, result: '```json\n{"a":1}\n```' }].forEach(print),
  tools: () => [{ ...init, tools: ["Bash"] }, { ...result, result: "{}" }].forEach(print),
  mcp: () => [{ ...init, mcp_servers: [{ name: "x" }] }, { ...result, result: "{}" }].forEach(print),
  silent: () => void print({ ...result, result: "{}" }),
  empty: () => [init, { ...result, result: " " }].forEach(print),
  cut: () => [init, { ...result, result: "{", stop_reason: "max_tokens" }].forEach(print),
  // The real one may ask a small model too, for its own purposes.
  hour: () => [init, {
    ...result, result: '{"a":1}',
    usage: { ...result.usage, input_tokens: 2, cache_creation_input_tokens: 2_934, cache_read_input_tokens: 0, cache_creation: { ephemeral_1h_input_tokens: 2_934, ephemeral_5m_input_tokens: 0 } },
    modelUsage: { hour: { inputTokens: 2 }, "claude-haiku-5-5": { inputTokens: 900, outputTokens: 70 } },
  }].forEach(print),
  // What the real one does after a limit: it asks again, and gives the rest.
  "goes-on": () => {
    [init, begin, end("max_tokens")].forEach(print);
    setTimeout(() => [begin, end("end_turn"), { ...result, result: '{"rest":1}' }].forEach(print), 12_000);
  },
  twice: () => [init, begin, end("refusal"), begin, end("end_turn"), { ...result, result: '{"a":1}' }].forEach(print),
  begins: () => {
    [init, begin].forEach(print);
    setInterval(() => {}, 1_000);
  },
  endless: () => [init, { ...result, result: '{"a":1}', stop_reason: null }].forEach(print),
  refusal: () => [init, { ...result, result: "", stop_reason: "refusal" }].forEach(print),
  crash: () => {
    process.stderr.write("Private words");
    process.exitCode = 3;
  },
  hang: () => void setInterval(() => {}, 1_000),
  flood: () => {
    const line = `${"x".repeat(65_535)}\n`;
    const more = () => process.stdout.write(line, more);
    more();
  },
};
const act = Object.hasOwn(modes, mode) ? modes[mode] : undefined;
if (act) act();
else refuse(mode);
