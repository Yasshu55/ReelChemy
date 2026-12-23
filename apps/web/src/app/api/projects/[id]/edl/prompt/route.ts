import { after } from "next/server";
import { getDb } from "@/db/client";
import { savePromptEdit } from "@/lib/edits";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { getLlmProvider } from "@/lib/llm";
import { getTracer } from "@/lib/llm/tracing";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const env = getEnv();
  return respond(() =>
    savePromptEdit(request, id, {
      env,
      db: getDb(),
      llm: getLlmProvider(env),
      trace: getTracer(env, after),
    }),
  );
}
