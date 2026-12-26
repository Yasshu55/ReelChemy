// Asks the Claude Code program on this computer for an answer, instead of a
// paid API. Development only. It runs in its own process (cli-server.ts), and
// neither the web app nor the worker may import it.
import { existsSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import {
  ProcessError,
  runProcess,
  withJobDirectory,
  type ProcessErrorCode,
} from "../src/process.ts";

/** An answer of 32,000 tokens arrives in as many small events. */
const MAX_STDOUT_BYTES = 40_000_000;
/** The levels of `claude --help`. Claude Code sends them on as they are. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
/** Never starts with a dash, so it cannot become an option. */
const MODEL = /^[a-z0-9][\w.[\]-]{0,99}$/i;

/** The same codes as LlmErrorCode in apps/web/src/lib/llm/types.ts. */
type LocalCliErrorCode =
  | "llm_timeout"
  | "llm_cancelled"
  | "llm_limited"
  | "llm_rejected"
  | "llm_unavailable"
  | "llm_truncated"
  | "llm_filtered"
  | "llm_bad_answer";
/** As in apps/web/src/lib/llm/types.ts. */
interface Usage {
  uncachedInputTokens: number | null;
  cacheWriteTokens: number | null;
  cacheWriteHourTokens: number | null;
  cacheReadTokens: number | null;
  outputTokens: number | null;
  thinkingTokens: number | null;
  /** What the program says, for every model that it used. */
  reportedCostUsd: number | null;
}

interface Message {
  role: "user" | "assistant";
  content: string;
  images?: { type: "image/png" | "image/jpeg"; base64: string }[] | undefined;
}

interface CliRequest {
  model: string;
  system: string;
  messages: Message[];
  effort: Effort;
  /** With the thoughts. */
  maxOutputTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface LocalCliProvider {
  generate(request: CliRequest): Promise<{ text: string; usage: Usage }>;
}

interface CliEnv {
  NODE_ENV?: string | undefined;
  ALLOW_LOCAL_CLI_LLM?: string | undefined;
  LOCAL_CLI_PATH?: string | undefined;
}

/** Safe to log. The detail is only ever a short category name. */
export class LocalCliError extends Error {
  readonly code: LocalCliErrorCode;
  readonly usage: Usage | null;

  constructor(code: LocalCliErrorCode, detail = "", usage: Usage | null = null) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "LocalCliError";
    this.code = code;
    this.usage = usage;
  }
}

/** Both guards of AGENTS.md. Anything but the exact values is a refusal. */
export function assertLocalCliAllowed(env: CliEnv) {
  if (env.NODE_ENV !== "development") {
    throw new Error("The local AI tool runs only with NODE_ENV=development");
  }
  if (env.ALLOW_LOCAL_CLI_LLM !== "true") {
    throw new Error("The local AI tool needs ALLOW_LOCAL_CLI_LLM=true");
  }
}

/**
 * Finds the one program that may run: a native Claude Code. A .cmd or .ps1
 * shim would need a shell, where a prompt could become a command. Other tools
 * are refused, because their isolation has not been checked here.
 *
 * @param configured LOCAL_CLI_PATH
 * @returns full path
 */
export function resolveCli(
  configured: string | undefined,
  options: { searchPath?: string; platform?: NodeJS.Platform } = {},
): string {
  const { searchPath = process.env.PATH ?? "", platform = process.platform } = options;
  const windows = platform === "win32";
  const { basename, delimiter, isAbsolute, join } = windows ? path.win32 : path.posix;
  const name = windows ? "claude.exe" : "claude";
  const same = (file: string) =>
    windows ? basename(file).toLowerCase() === name : basename(file) === name;
  const isFile = (file: string) => existsSync(file) && statSync(file).isFile();

  if (configured !== undefined) {
    if (!isAbsolute(configured) || !same(configured)) {
      throw new Error(`LOCAL_CLI_PATH must be the full path of ${name}. No other tool is supported.`);
    }
    if (!isFile(configured)) throw new Error("LOCAL_CLI_PATH does not exist");
    return configured;
  }
  // A relative entry would depend on the current folder, so it is skipped.
  const found = searchPath
    .split(delimiter)
    .filter((directory) => isAbsolute(directory))
    .map((directory) => join(directory, name))
    .find(isFile);
  if (!found) throw new Error(`${name} is not on PATH. Install Claude Code or set LOCAL_CLI_PATH.`);
  return found;
}

/**
 * Every argument is fixed except the model name, the effort and a file made
 * here. The prompt goes through stdin.
 */
function argumentsFor({ model, effort }: Pick<CliRequest, "model" | "effort">, systemFile: string, hasImages: boolean) {
  return [
    "-p",
    // Pictures travel in the message itself, so no file has to be readable.
    ...(hasImages ? ["--input-format", "stream-json"] : []),
    "--output-format", "stream-json",
    // Says at once when an answer reached its limit. See readStream.
    "--include-partial-messages",
    "--verbose",
    "--model", model,
    "--system-prompt-file", systemFile,
    // No tools of any kind, and nobody who could allow one.
    "--tools", "",
    "--strict-mcp-config",
    "--no-chrome",
    "--permission-mode", "dontAsk",
    "--permission-prompts", "none",
    // None of the user's or a folder's settings, hooks, skills or notes.
    "--restricted",
    "--safe-mode",
    "--setting-sources", "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--max-turns", "1",
    "--effort", effort,
  ];
}

/** Only what the program needs to find its own sign-in. No key is passed on. */
function cliEnvironment(maxOutputTokens: number) {
  const env: Record<string, string> = {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
    // One request for one question. Otherwise it repeats a failed or refused
    // one by itself, also with another model.
    CLAUDE_CODE_MAX_RETRIES: "0",
    CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: "1",
    CLAUDE_CODE_DISABLE_REFUSAL_RETRY: "1",
    // It caches the system prompt by itself, as the switches that turn this off
    // are not passed on. This makes the cache last 5 minutes, as in our calls to
    // the API, and not an hour at a higher price. So the costs can be compared.
    FORCE_PROMPT_CACHING_5M: "1",
  };
  for (const name of ["USERPROFILE", "USER", "CLAUDE_CONFIG_DIR"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return env;
}

/**
 * JSON, so the text can never start with a slash command. In a prompt, "@" and
 * a path would attach that file even without tools, so it is always escaped.
 */
export function encodePrompt(messages: Message[]) {
  const json = JSON.stringify(messages.map(({ role, content }) => ({ role, content })));
  return `This JSON holds the conversation so far. Answer its last message.\n${json.replaceAll("@", "\\u0040")}\n`;
}

/** The same text as one message event, with the pictures after it. */
export function encodeWithImages(messages: Message[]) {
  const images = messages.flatMap((message) => message.images ?? []);
  const content = [
    { type: "text", text: encodePrompt(messages) },
    ...images.map(({ type, base64 }) => ({ type: "image", source: { type: "base64", media_type: type, data: base64 } })),
  ];
  return `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
}

const maybe = z.number().int().nonnegative().nullish().catch(null);
const InputSchema = z.object({
  input_tokens: maybe,
  cache_creation_input_tokens: maybe,
  cache_creation: z.object({ ephemeral_1h_input_tokens: maybe }).nullish().catch(null),
  cache_read_input_tokens: maybe,
});
const OutputSchema = z.object({ output_tokens: maybe, output_tokens_details: z.object({ thinking_tokens: maybe }).nullish().catch(null) });
/** The counts of one answer, as Anthropic's API sends them. */
const StartSchema = z.object({
  type: z.literal("stream_event"),
  event: z.object({
    type: z.literal("message_start"),
    message: z.object({ usage: InputSchema }),
  }),
});
const EndSchema = z.object({
  type: z.literal("stream_event"),
  event: z.object({
    type: z.literal("message_delta"),
    delta: z.object({ stop_reason: z.string().nullish() }),
    usage: OutputSchema.nullish().catch(null),
  }),
});
const CUT_OFF = ["max_tokens", "model_context_window_exceeded"];
const InitSchema = z.object({
  type: z.literal("system"),
  subtype: z.literal("init"),
  tools: z.array(z.unknown()),
  mcp_servers: z.array(z.unknown()),
});
const AssistantSchema = z.object({ type: z.literal("assistant"), error: z.string().optional() });
const ResultSchema = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().catch(""),
  stop_reason: z.string().nullable().catch(null),
  total_cost_usd: z.number().nonnegative().nullable().catch(null),
  // Of the answers of the model that was asked for, and of no other.
  usage: InputSchema.extend(OutputSchema.shape).nullish().catch(null),
});

const CATEGORIES: Record<string, LocalCliErrorCode> = {
  rate_limit: "llm_limited",
  billing_error: "llm_limited",
  overloaded: "llm_unavailable",
  server_error: "llm_unavailable",
  max_output_tokens: "llm_truncated",
  authentication_failed: "llm_rejected",
  oauth_org_not_allowed: "llm_rejected",
  account_on_hold: "llm_rejected",
  model_not_found: "llm_rejected",
  invalid_request: "llm_rejected",
};

/**
 * Reads the events of the program, one JSON object per line, while it runs.
 * After an answer that reached its limit the program asks the model by itself
 * to go on, up to three times, and then gives only the last piece. So
 * `onCutOff` has to end it at that moment.
 */
function readStream(onCutOff: () => void) {
  const decoder = new StringDecoder("utf8");
  const events: unknown[] = [];
  let rest = "";
  let size = 0;
  const read = (line: string) => {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    const end = EndSchema.safeParse(event).data;
    // The pieces of the answer come again in the result, so they are not kept.
    const isPiece = z.object({ type: z.literal("stream_event") }).safeParse(event).success;
    if (!isPiece || end || StartSchema.safeParse(event).success) events.push(event);
    if (end && CUT_OFF.includes(end.event.delta.stop_reason ?? "")) onCutOff();
  };
  return {
    events,
    /** False if this is more than any answer needs. */
    take(chunk: Buffer): boolean {
      size += chunk.length;
      if (size > MAX_STDOUT_BYTES) return false;
      const lines = (rest + decoder.write(chunk)).split("\n");
      rest = lines.pop() ?? "";
      lines.forEach(read);
      return true;
    },
    finish: () => read(rest),
  };
}

const reader = (events: readonly unknown[]) => <T>(schema: z.ZodType<T>): T[] =>
  events.flatMap((event) => schema.safeParse(event).data ?? []);

/** Cached input is counted apart from the rest, and the two kinds of cache from each other. */
function readUsage(input: z.infer<typeof InputSchema> | null | undefined, output: z.infer<typeof OutputSchema> | null | undefined, reportedCostUsd: number | null): Usage {
  const written = input?.cache_creation_input_tokens ?? null;
  const hour = input?.cache_creation?.ephemeral_1h_input_tokens ?? null;
  return {
    uncachedInputTokens: input?.input_tokens ?? null,
    cacheWriteTokens: written === null ? null : Math.max(0, written - (hour ?? 0)),
    cacheWriteHourTokens: hour,
    cacheReadTokens: input?.cache_read_input_tokens ?? null,
    outputTokens: output?.output_tokens ?? null,
    thinkingTokens: output?.output_tokens_details?.thinking_tokens ?? null,
    reportedCostUsd,
  };
}

/** What is known about an answer without a result. Null if it never began. */
function usageSoFar(events: readonly unknown[]): Usage | null {
  const all = reader(events);
  const start = all(StartSchema).at(-1)?.event.message.usage;
  return start ? readUsage(start, all(EndSchema).at(-1)?.event.usage, null) : null;
}

export function readOutput(events: readonly unknown[]): { text: string; usage: Usage } {
  const all = reader(events);

  // The program says what it switched on. Anything but nothing is a refusal.
  const starts = all(InitSchema);
  if (starts.length === 0) throw new LocalCliError("llm_bad_answer", "no_start_event");
  if (starts.some(({ tools, mcp_servers }) => tools.length + mcp_servers.length > 0)) {
    throw new LocalCliError("llm_rejected", "tools_not_disabled");
  }
  const result = all(ResultSchema).at(-1);
  if (!result) throw new LocalCliError("llm_bad_answer", "no_result");

  const usage = readUsage(result.usage, result.usage, result.total_cost_usd);
  const category = all(AssistantSchema).find(({ error }) => error)?.error;
  if (category && Object.hasOwn(CATEGORIES, category)) {
    throw new LocalCliError(CATEGORIES[category] ?? "llm_unavailable", category, usage);
  }
  // More than one answer means that it went on after a limit. See readStream.
  if (CUT_OFF.includes(result.stop_reason ?? "") || all(StartSchema).length > 1) throw new LocalCliError("llm_truncated", "", usage);
  if (result.stop_reason === "refusal") throw new LocalCliError("llm_filtered", "", usage);
  if (result.is_error || result.subtype !== "success") {
    throw new LocalCliError("llm_unavailable", "failed", usage);
  }
  // Without this word the answer has no real end.
  if (result.stop_reason !== "end_turn") throw new LocalCliError("llm_bad_answer", "no_end", usage);
  // There is no JSON mode here, so models like to wrap JSON in a code block.
  const text = result.result.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/, "$1");
  if (text === "") throw new LocalCliError("llm_bad_answer", "empty", usage);
  return { text, usage };
}

const PROCESS_CODES: Record<ProcessErrorCode, LocalCliErrorCode> = {
  timeout: "llm_timeout",
  aborted: "llm_cancelled",
  output_too_large: "llm_bad_answer",
  not_found: "llm_unavailable",
  failed: "llm_unavailable",
};

/**
 * Throws before doing anything else unless both guards allow it.
 *
 * @param replace for tests: a stand-in program
 */
export function createLocalCliProvider(
  env: CliEnv,
  replace: { command?: [string, ...string[]] } = {},
): LocalCliProvider {
  assertLocalCliAllowed(env);
  const [file, ...first] = replace.command ?? [resolveCli(env.LOCAL_CLI_PATH)];
  return {
    async generate({ model, system, messages, effort, maxOutputTokens, timeoutMs, signal }) {
      if (!MODEL.test(model)) throw new LocalCliError("llm_rejected", "invalid_model");
      return withJobDirectory(async (directory) => {
        const systemFile = path.join(directory, "system.txt");
        await writeFile(systemFile, system);
        // An empty folder of its own, so there is no project to look at.
        const cwd = path.join(directory, "empty");
        await mkdir(cwd);
        const hasImages = messages.some(({ images }) => images !== undefined && images.length > 0);
        const stopper = new AbortController();
        let ending: LocalCliErrorCode | null = null;
        const stop = (code: LocalCliErrorCode) => {
          ending ??= code;
          stopper.abort();
        };
        const stream = readStream(() => stop("llm_truncated"));
        try {
          await runProcess(file, [...first, ...argumentsFor({ model, effort }, systemFile, hasImages)], {
            timeoutMs,
            onOutput: async (chunk) => {
              if (!stream.take(chunk)) stop("llm_bad_answer");
            },
            input: hasImages ? encodeWithImages(messages) : encodePrompt(messages),
            cwd,
            env: cliEnvironment(maxOutputTokens),
            signal: signal ? AbortSignal.any([signal, stopper.signal]) : stopper.signal,
          });
        } catch (error) {
          if (!(error instanceof ProcessError)) throw new LocalCliError("llm_unavailable");
          stream.finish();
          const { events } = stream;
          if (ending) throw new LocalCliError(ending, "stopped", usageSoFar(events));
          // It also ends with an error code after reporting a normal failure.
          if (error.code === "failed" && reader(events)(ResultSchema).length > 0) readOutput(events);
          throw new LocalCliError(PROCESS_CODES[error.code], error.code, usageSoFar(events));
        }
        stream.finish();
        return readOutput(stream.events);
      });
    },
  };
}
