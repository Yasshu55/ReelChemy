import { getDb } from "@/db/client";
import { removeAsset } from "@/lib/assets";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string; assetId: string }> },
): Promise<Response> {
  const { id, assetId } = await params;
  return respond(() => removeAsset(request, id, assetId, { env: getEnv(), db: getDb() }));
}
