import { redirect } from "next/navigation";
import { getDb } from "@/db/client";
import { listProjects } from "@/db/projects";
import { getPageUserId } from "@/lib/page-auth";
import { ProjectStatus } from "./ProjectStatus";
import { RunCard } from "./RunCard";
import { SignOut } from "./SignOut";
import { StartBox } from "./StartBox";

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ project?: string | string[] }> }) {
  const userId = await getPageUserId();
  if (!userId) redirect("/login?resume");
  const [projects, { project: wanted }] = await Promise.all([listProjects(getDb(), userId), searchParams]);
  // Without a choice, the newest one, if it was started here.
  const shown = projects.find(({ id }) => id === wanted) ?? projects[0];
  return (
    <main className="mx-auto flex min-h-dvh max-w-4xl flex-col gap-8 px-6 py-10">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Make a video</h1>
        <SignOut />
      </header>
      <StartBox />
      {shown?.hasRun && <RunCard key={shown.id} projectId={shown.id} />}
      <section aria-label="Your projects" className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Your projects</h2>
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
                <ProjectStatus
                  // A new state starts without the last click's message.
                  key={project.status}
                  projectId={project.id}
                  title={project.title}
                  status={project.status}
                  errorCode={project.errorCode}
                  hasRun={project.hasRun}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
      <footer className="mt-auto text-sm text-neutral-400">
        Stock clips:{" "}
        <a href="https://coverr.co" target="_blank" rel="noreferrer" className="underline">Videos by Coverr</a>
        {" and "}
        <a href="https://commons.wikimedia.org" target="_blank" rel="noreferrer" className="underline">Wikimedia Commons</a>
      </footer>
    </main>
  );
}
