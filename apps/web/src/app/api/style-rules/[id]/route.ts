import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { forgetRule } from "@/lib/style-rules";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return respond(() => forgetRule(request, id, { env: getEnv(), db: getDb() }));
}
