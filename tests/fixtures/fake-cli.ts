// Stands in for Claude Code. The model name picks what it does. The event
// format was copied from version 2.1.331 while signed out.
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
