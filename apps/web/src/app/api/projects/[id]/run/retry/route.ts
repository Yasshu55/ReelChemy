import { after } from "next/server";
import { respond } from "@/lib/http";
import { retryRun } from "@/lib/run";
import { getRunContext } from "@/lib/run-context";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return respond(() => retryRun(request, id, getRunContext(), (work) => after(work)));
}
