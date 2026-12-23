import type { Metadata } from "next";
import { Studio } from "./Studio";

export const metadata: Metadata = { title: "Editor · ReelChemy" };

/**
 * Holds no project data, so it needs no session check. Studio reads the
 * project through the API, which checks the owner and can renew a session
 * that ran out without leaving the page.
 */
export default async function EditorPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <Studio projectId={id} />;
}
