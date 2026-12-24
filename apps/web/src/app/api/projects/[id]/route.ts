import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { showProject } from "@/lib/project-view";
import { driveLater } from "@/lib/run-context";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return respond(() =>
    showProject(request, id, { env: getEnv(), db: getDb() }, driveLater),
  );
}
