import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { prepareCutouts } from "@/lib/cutouts";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return respond(() =>
    prepareCutouts(request, id, { env: getEnv(), db: getDb() }),
  );
}
