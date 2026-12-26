import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { removeUserStyle } from "@/lib/user-styles";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return respond(() => removeUserStyle(request, id, { env: getEnv(), db: getDb() }));
}
