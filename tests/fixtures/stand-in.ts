// Plays Neon, R2, Deepgram, Sarvam, OpenAI and Langfuse for the offline browser test. Keeps
// everything in memory. The database is a real Postgres with the migrations.
import { createServer, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import { createTestDb } from "../../apps/web/tests/pglite.ts";
import { CRITIC_SYSTEM, STORY_SYSTEM } from "../../packages/editorial/src/index.ts";
import { STAND_IN } from "./offline-fetch.ts";
import { paragraphs } from "./speech.ts";

interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

const { client } = await createTestDb();
const objects = new Map<string, { body: Buffer; type: string; etag: string; at: Date }>();

// Neon sends and expects every value as text.
const asText = new Proxy({}, {
  get: () => (value: string) => value,
  has: () => true,
});

async function database({ query, params }: { query: string; params: string[] }): Promise<Reply> {
  try {
    const types = await client.describeQuery(query);
    const result = await client.query(query, params, {
      rowMode: "array",
      parsers: asText,
      serializers: Object.fromEntries(
        types.queryParams.map(({ dataTypeID }) => [
          dataTypeID,
          (value: unknown) => String(value),
        ]),
      ),
    });
    return {
      body: {
        command: query.trim().split(/\s/, 1)[0]?.toUpperCase(),
        fields: result.fields,
        rows: result.rows,
        rowCount: result.affectedRows || result.rows.length,
      },
    };
  } catch (error) {
    return { status: 400, body: { message: String(error) } };
  }
}

function storage(
  method: string,
  key: string,
  headers: IncomingHttpHeaders,
  body: Buffer,
  query: URLSearchParams,
): Reply {
  const object = objects.get(key);
  if (method === "PUT") {
    if (headers["if-none-match"] === "*" && object) return { status: 412 };
    objects.set(key, {
      body,
      type: headers["content-type"] ?? "",
      etag: `"${objects.size}-${body.length}"`,
      at: new Date(),
    });
    return {};
  }
  if (method === "DELETE") {
    objects.delete(key);
    return { status: 204 };
  }
  if (!object) return { status: 404 };
  if (headers["if-match"] && headers["if-match"] !== object.etag) return { status: 412 };
  const shared = {
    "content-type": object.type,
    etag: object.etag,
    "last-modified": object.at.toUTCString(),
    "accept-ranges": "bytes",
    ...(query.has("response-content-disposition")
      ? { "content-disposition": query.get("response-content-disposition") ?? "" }
      : {}),
  };
  const range = /^bytes=(\d+)-(\d*)$/.exec(headers.range ?? "");
  const start = Number(range?.[1] ?? 0);
  const size = object.body.length;
  const end = Math.min(Number(range?.[2] || size - 1), size - 1);
  return {
    status: range ? 206 : 200,
    headers: {
      ...shared,
      ...(range ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
      "content-length": String(end - start + 1),
    },
    ...(method === "HEAD" ? {} : { body: object.body.subarray(start, end + 1) }),
  };
}

// The script's words, spread over 40 seconds.
const words = paragraphs.join(" ").split(/\s+/);
const spoken = words.map((text, i) => {
  const step = 40 / words.length;
  return { text, start: i * step, end: (i + 0.8) * step };
});
const deepgram = {
  metadata: { request_id: "offline-deepgram" },
  results: {
    channels: [
      {
        alternatives: [
          {
            transcript: words.join(" "),
            words: spoken.map(({ text, start, end }) => ({
              word: text.toLowerCase().replace(/[^a-z]/g, ""),
              punctuated_word: text,
              start,
              end,
              confidence: 0.9,
            })),
          },
        ],
      },
    ],
  },
};
const STORE = "https://sarvam.offline.example";
const sarvam: Record<string, () => unknown> = {
  "POST ": () => ({ job_id: "offline-sarvam" }),
  "POST /upload-files": () => ({
    upload_urls: { "speech.wav": { file_url: `${STORE}/in` } },
    storage_container_type: "Azure",
  }),
  "POST /offline-sarvam/start": () => ({}),
  "GET /offline-sarvam/status": () => ({
    job_state: "Completed",
    job_details: [{ state: "Success", outputs: [{ file_name: "0.json" }] }],
  }),
  "POST /download-files": () => ({
    download_urls: { "0.json": { file_url: `${STORE}/out` } },
  }),
};

/**
 * What the AI answers, and how Langfuse behaves. A test sets it with PUT
 * /control and reads it, with everything received since, with GET.
 */
const ai: {
  replies: string[];
  delayMs: number;
  langfuse: "ok" | "down" | "silent";
  asked: unknown[];
  traces: unknown[];
} = { replies: [], delayMs: 0, langfuse: "ok", asked: [], traces: [] };

async function chat(body: Buffer): Promise<Reply> {
  const asked = JSON.parse(body.toString()) as { messages: { content: string }[] };
  // What a model does before and after it plans is no part of the replies.
  // The style of the video comes after these.
  const system = asked.messages[0]?.content ?? "";
  const side = system.startsWith(STORY_SYSTEM) ? "{}" : system.startsWith(CRITIC_SYSTEM) ? '{"weak":[],"missing":[]}' : null;
  if (side === null) ai.asked.push(asked);
  await new Promise((resolve) => setTimeout(resolve, ai.delayMs));
  const content = side ?? ai.replies.shift();
  if (content === undefined) return { status: 503, body: { error: { message: "no reply set" } } };
  return {
    headers: { "content-type": "application/json" },
    body: {
      id: "offline-chat",
      object: "chat.completion",
      created: 1_766_448_000,
      model: "offline-model",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 },
    },
  };
}

async function langfuse(headers: IncomingHttpHeaders, body: Buffer): Promise<Reply> {
  ai.traces.push({ headers, body: JSON.parse(body.toString()) });
  if (ai.langfuse === "silent") await new Promise(() => undefined);
  return ai.langfuse === "ok" ? { body: {} } : { status: 503, body: "down" };
}

async function answer(
  { method = "", url = "", headers }: IncomingMessage,
  body: Buffer,
): Promise<Reply> {
  const { pathname, searchParams } = new URL(url, STAND_IN);
  const [, host = "", ...rest] = pathname.split("/");
  const path = `/${rest.join("/")}`;
  if (host === "health") return { body: {} };
  if (host === "control") {
    if (method === "PUT") {
      const fresh = { replies: [], delayMs: 0, langfuse: "ok", asked: [], traces: [] };
      Object.assign(ai, fresh, JSON.parse(body.toString()));
    }
    return { body: ai };
  }
  if (host === "langfuse.offline.example") {
    return path === "/api/public/otel/v1/traces" ? langfuse(headers, body) : { status: 404 };
  }
  if (host === "api.openai.com" && path === "/v1/chat/completions") return chat(body);
  if (host.endsWith(".r2.cloudflarestorage.com")) {
    return storage(method, path, headers, body, searchParams);
  }
  if (path === "/sql") return database(JSON.parse(body.toString()));
  if (host === "api.deepgram.com") return { body: deepgram };
  if (host === "sarvam.offline.example") {
    return method === "PUT"
      ? { status: 201 }
      : { body: { transcript: words.join(" "), words: spoken } };
  }
  const step = sarvam[`${method} ${path.replace("/speech-to-text/job/v1", "")}`];
  return step ? { body: step() } : { status: 404 };
}

createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const reply = await answer(request, Buffer.concat(chunks)).catch((error) => {
    console.error(error);
    return { status: 500 } as Reply;
  });
  const { status = 200, headers = {}, body } = reply;
  response.writeHead(status, headers);
  response.end(
    body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  );
}).listen(Number(new URL(STAND_IN).port), "127.0.0.1");
