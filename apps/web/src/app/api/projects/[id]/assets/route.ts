import { getDb } from "@/db/client";
import { addAsset } from "@/lib/assets";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return respond(() => addAsset(request, id, { env: getEnv(), db: getDb() }));
}
