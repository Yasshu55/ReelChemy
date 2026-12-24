import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { closeProposal } from "@/lib/proposals";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; proposalId: string }> },
): Promise<Response> {
  const { id, proposalId } = await params;
  return respond(() => closeProposal(request, id, proposalId, { env: getEnv(), db: getDb() }));
}
