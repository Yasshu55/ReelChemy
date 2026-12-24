import { after } from "next/server";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { getLlmProvider } from "@/lib/llm";
import { getTracer } from "@/lib/llm/tracing";
import { changeProposal } from "@/lib/proposals";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; proposalId: string }> },
): Promise<Response> {
  const { id, proposalId } = await params;
  const env = getEnv();
  return respond(() =>
    changeProposal(request, id, proposalId, { env, db: getDb(), llm: getLlmProvider(env), trace: getTracer(env, after) }),
  );
}
