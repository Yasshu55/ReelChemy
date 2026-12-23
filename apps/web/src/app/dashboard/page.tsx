import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { listProjects } from "@/db/projects";
import { getPageUserId } from "@/lib/page-auth";
import { SignOut } from "./SignOut";
import { Upload } from "./Upload";

// The server cannot tell whether a browser upload finished until ingest starts.
const STATUS_LABELS = {
  uploading: "Not processed yet",
  ingesting: "Processing",
  ready: "Ready",
  failed: "Failed",
} as const;

export default async function DashboardPage() {
  const userId = await getPageUserId();
  if (!userId) redirect("/login?resume");
  const projects = await listProjects(getDb(), userId);
  return (
    <main className="mx-auto flex min-h-dvh max-w-4xl flex-col gap-8 px-6 py-10">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Your projects</h1>
        <SignOut />
      </header>
      <Upload />
      {projects.length === 0 ? (
        <p className="text-neutral-300">No projects yet.</p>
      ) : (
        <ul className="divide-y divide-neutral-800">
          {projects.map((project) => (
            <li
              key={project.id}
              className="flex items-center justify-between gap-4 py-4"
            >
              <span className="truncate">{project.title}</span>
              <span className="shrink-0 text-sm text-neutral-400">
                {STATUS_LABELS[project.status]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
