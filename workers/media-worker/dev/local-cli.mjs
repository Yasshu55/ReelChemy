// Asks the Claude Code program on this computer for an answer, instead of a
// paid API. Development only. It runs in its own process (cli-server.mjs), and
// neither the web app nor the worker may import it.
import { existsSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ProcessError, runProcess, withJobDirectory } from "../src/process.mjs";

const TIMEOUT_MS = 120_000;
const MAX_STDOUT_BYTES = 2_000_000;
const MAX_OUTPUT_TOKENS = 8_192;
/** Never starts with a dash, so it cannot become an option. */
const MODEL = /^[a-z0-9][\w.[\]-]{0,99}$/i;

/**
 * The same codes as LlmErrorCode in apps/web/src/lib/llm/types.ts.
 * @typedef {"llm_timeout" | "llm_cancelled" | "llm_limited" | "llm_rejected" | "llm_unavailable" | "llm_truncated" | "llm_filtered" | "llm_bad_answer"} LocalCliErrorCode
 */
/** @typedef {{ inputTokens: number | null, outputTokens: number | null, thinkingTokens: number | null, costUsd: number | null }} Usage */
/** @typedef {{ role: "user" | "assistant", content: string }} Message */
/** @typedef {{ model: string, system: string, messages: Message[], signal?: AbortSignal }} CliRequest */
/** @typedef {{ generate(request: CliRequest): Promise<{ text: string, usage: Usage }> }} LocalCliProvider */

/** Safe to log. The detail is only ever a short category name. */
export class LocalCliError extends Error {
  /**
   * @param {LocalCliErrorCode} code
   * @param {string} [detail]
   * @param {Usage | null} [usage]
   */
  constructor(code, detail = "", usage = null) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "LocalCliError";
    this.code = code;
    this.usage = usage;
  }
}

/**
 * Both guards of AGENTS.md. Anything but the exact values is a refusal.
 *
 * @param {{ NODE_ENV?: string | undefined, ALLOW_LOCAL_CLI_LLM?: string | undefined }} env
 */
export function assertLocalCliAllowed(env) {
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
 * @param {string | undefined} configured LOCAL_CLI_PATH
 * @param {{ searchPath?: string, platform?: NodeJS.Platform }} [options]
 * @returns {string} full path
 */
export function resolveCli(configured, options = {}) {
  const { searchPath = process.env.PATH ?? "", platform = process.platform } = options;
  const windows = platform === "win32";
  const { basename, delimiter, isAbsolute, join } = windows ? path.win32 : path.posix;
  const name = windows ? "claude.exe" : "claude";
  const same = (/** @type {string} */ file) =>
    windows ? basename(file).toLowerCase() === name : basename(file) === name;
  /** @param {string} file */
  const isFile = (file) => existsSync(file) && statSync(file).isFile();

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
 * Every argument is fixed except the model name and a file made here. The
 * prompt goes through stdin.
 *
 * @param {string} model
 * @param {string} systemFile
 */
function argumentsFor(model, systemFile) {
  return [
    "-p",
    "--output-format", "stream-json",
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
    "--effort", "low",
  ];
}

/** Only what the program needs to find its own sign-in. No key is passed on. */
function cliEnvironment() {
  /** @type {Record<string, string>} */
  const env = {
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(MAX_OUTPUT_TOKENS),
    CLAUDE_CODE_MAX_RETRIES: "0",
    MAX_THINKING_TOKENS: "0",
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
 *
 * @param {Message[]} messages
 */
export function encodePrompt(messages) {
  const json = JSON.stringify(messages.map(({ role, content }) => ({ role, content })));
  return `This JSON holds the conversation so far. Answer its last message.\n${json.replaceAll("@", "\\u0040")}\n`;
}

const count = z.number().int().nonnegative().catch(0);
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
  usage: z
    .object({
      input_tokens: count,
      cache_creation_input_tokens: count,
      cache_read_input_tokens: count,
      output_tokens: count,
      output_tokens_details: z
        .object({ thinking_tokens: z.number().int().nonnegative() })
        .nullable()
        .catch(null),
    })
    .nullable()
    .catch(null),
});

/** @type {Record<string, LocalCliErrorCode>} */
const CATEGORIES = {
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
 * @param {string} stdout one JSON event per line
 * @returns {{ text: string, usage: Usage }}
 */
export function readOutput(stdout) {
  const events = stdout.split(/\r?\n/).flatMap((line) => {
    try {
      return line.trim() ? [/** @type {unknown} */ (JSON.parse(line))] : [];
    } catch {
      return [];
    }
  });
  /** @template T @param {z.ZodType<T>} schema @returns {T[]} */
  const all = (schema) => events.flatMap((event) => schema.safeParse(event).data ?? []);

  // The program says what it switched on. Anything but nothing is a refusal.
  const starts = all(InitSchema);
  if (starts.length === 0) throw new LocalCliError("llm_bad_answer", "no_start_event");
  if (starts.some(({ tools, mcp_servers }) => tools.length + mcp_servers.length > 0)) {
    throw new LocalCliError("llm_rejected", "tools_not_disabled");
  }
  const result = all(ResultSchema).at(-1);
  if (!result) throw new LocalCliError("llm_bad_answer", "no_result");

  const { usage: raw } = result;
  /** @type {Usage} */
  const usage = {
    inputTokens: raw && raw.input_tokens + raw.cache_creation_input_tokens + raw.cache_read_input_tokens,
    outputTokens: raw && raw.output_tokens,
    thinkingTokens: raw?.output_tokens_details?.thinking_tokens ?? null,
    costUsd: result.total_cost_usd,
  };
  const category = all(AssistantSchema).find(({ error }) => error)?.error;
  if (category && Object.hasOwn(CATEGORIES, category)) {
    throw new LocalCliError(CATEGORIES[category] ?? "llm_unavailable", category, usage);
  }
  if (result.stop_reason === "max_tokens") throw new LocalCliError("llm_truncated", "", usage);
  if (result.stop_reason === "refusal") throw new LocalCliError("llm_filtered", "", usage);
  if (result.is_error || result.subtype !== "success") {
    throw new LocalCliError("llm_unavailable", "failed", usage);
  }
  // There is no JSON mode here, so models like to wrap JSON in a code block.
  const text = result.result.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/, "$1");
  if (text === "") throw new LocalCliError("llm_bad_answer", "empty", usage);
  return { text, usage };
}

/** @type {Record<import("../src/process.mjs").ProcessErrorCode, LocalCliErrorCode>} */
const PROCESS_CODES = {
  timeout: "llm_timeout",
  aborted: "llm_cancelled",
  output_too_large: "llm_bad_answer",
  not_found: "llm_unavailable",
  failed: "llm_unavailable",
};

/**
 * Throws before doing anything else unless both guards allow it.
 *
 * @param {{ NODE_ENV?: string | undefined, ALLOW_LOCAL_CLI_LLM?: string | undefined, LOCAL_CLI_PATH?: string | undefined }} env
 * @param {{ command?: [string, ...string[]], timeoutMs?: number }} [replace] for tests: a stand-in program
 * @returns {LocalCliProvider}
 */
export function createLocalCliProvider(env, replace = {}) {
  assertLocalCliAllowed(env);
  const [file, ...first] = replace.command ?? [resolveCli(env.LOCAL_CLI_PATH)];
  const { timeoutMs = TIMEOUT_MS } = replace;
  return {
    async generate({ model, system, messages, signal }) {
      if (!MODEL.test(model)) throw new LocalCliError("llm_rejected", "invalid_model");
      return withJobDirectory(async (directory) => {
        const systemFile = path.join(directory, "system.txt");
        await writeFile(systemFile, system);
        // An empty folder of its own, so there is no project to look at.
        const cwd = path.join(directory, "empty");
        await mkdir(cwd);
        /** @type {string} */
        let stdout;
        try {
          stdout = await runProcess(file, [...first, ...argumentsFor(model, systemFile)], {
            timeoutMs,
            maxOutputBytes: MAX_STDOUT_BYTES,
            input: encodePrompt(messages),
            cwd,
            env: cliEnvironment(),
            ...(signal ? { signal } : {}),
          });
        } catch (error) {
          if (!(error instanceof ProcessError)) throw new LocalCliError("llm_unavailable");
          // It also ends with an error code after reporting a normal failure.
          if (error.code === "failed" && error.stdout.includes('"type":"result"')) {
            readOutput(error.stdout);
          }
          throw new LocalCliError(PROCESS_CODES[error.code], error.code);
        }
        return readOutput(stdout);
      });
    },
  };
}
