import Link from "next/link";
import { redirect } from "next/navigation";
import { SiteFooter, SiteHeader } from "@/components/Site";
import { getDb } from "@/db/client";
import { listProjects } from "@/db/projects";
import { getEnv } from "@/lib/env";
import { listModels } from "@/lib/llm";
import { getPageUserId } from "@/lib/page-auth";
import { listSpeech } from "@/lib/speech";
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
    <div className="flex min-h-dvh flex-col">
      <SiteHeader>
        <Link href="/" className="hidden px-2 py-2 text-muted hover:text-ink sm:block">Home</Link>
        <Link href="/dashboard/runs" className="px-2 py-2 text-muted hover:text-ink">Costs and times</Link>
        <SignOut />
      </SiteHeader>
      <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-10 px-4 py-10 sm:px-6">
        <h1 className="text-4xl font-extrabold tracking-[-0.03em]">Make a video</h1>
        <StartBox hasModel={listModels(getEnv()).length > 0} speech={listSpeech(getEnv())} />
        {shown?.hasRun && <RunCard key={shown.id} projectId={shown.id} />}
        <section aria-label="Your projects" className="flex flex-col gap-4">
          <h2 className="text-xl font-bold">Your projects</h2>
          {projects.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-edge px-5 py-8 text-center text-muted">No projects yet. Your first video will show up here.</p>
          ) : (
            <ul className="divide-y divide-line rounded-2xl border border-line bg-surface">
              {projects.map((project) => (
                <li
                  key={project.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 py-4"
                >
                  <span className="min-w-0 truncate font-medium">{project.title}</span>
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
      </main>
      <SiteFooter />
    </div>
  );
}
