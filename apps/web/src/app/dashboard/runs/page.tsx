import Link from "next/link";
import { redirect } from "next/navigation";
import { SiteFooter, SiteHeader } from "@/components/Site";
import { getDb } from "@/db/client";
import { listRunReports } from "@/db/run-reports";
import { getPageUserId } from "@/lib/page-auth";
import { byTag, toLines } from "@/lib/run-report";
import { SignOut } from "../SignOut";

/** What the automatic edits of the signed-in user cost, side by side (SPEC.md §7.11). */
export default async function RunsPage() {
  const userId = await getPageUserId();
  if (!userId) redirect("/login?resume");
  const groups = byTag(await listRunReports(getDb(), { owner: { userId } }));
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader>
        <Link href="/dashboard" className="px-2 py-2 text-muted hover:text-ink">Your videos</Link>
        <SignOut />
      </SiteHeader>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-10 px-4 py-10 sm:px-6">
        <div className="flex flex-col gap-3">
          <h1 className="text-4xl font-extrabold tracking-[-0.03em]">Costs and times</h1>
          <p className="max-w-2xl text-muted">
            Your last 50 automatic edits. Give two videos the same tag to see them side by side. The cost is what the calls would cost through the API, by the public prices.
          </p>
        </div>
        {groups.length === 0 && (
          <p className="rounded-2xl border border-dashed border-edge px-5 py-8 text-center text-muted">No automatic edits yet.</p>
        )}
        {groups.map(({ tag, reports }) => {
          const [title, ...lines] = toLines(reports);
          const name = tag === null ? "Without a tag" : `Tag: ${tag}`;
          return (
            <section key={tag ?? ""} aria-label={name} className="flex flex-col gap-4">
              <h2 className="text-xl font-bold">{name}</h2>
              <div className="overflow-x-auto rounded-2xl border border-line bg-surface">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-line">
                      <th scope="col" className="px-4 py-3 font-medium text-muted">{title!.label}</th>
                      {title!.cells.map((cell, index) => (
                        <th key={reports[index]!.projectId} scope="col" className="min-w-44 px-4 py-3">{cell}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map(({ label, isHead, cells }, row) =>
                      isHead ? (
                        <tr key={row} className="border-y border-line bg-raised">
                          <th scope="colgroup" colSpan={cells.length + 1} className="px-4 py-2 font-medium">{label}</th>
                        </tr>
                      ) : (
                        <tr key={row}>
                          <th scope="row" className="px-4 py-1.5 font-normal text-muted">{label}</th>
                          {cells.map((cell, index) => (
                            <td key={reports[index]!.projectId} className="px-4 py-1.5 tabular-nums">{cell}</td>
                          ))}
                        </tr>
                      ),
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </main>
      <SiteFooter />
    </div>
  );
}
