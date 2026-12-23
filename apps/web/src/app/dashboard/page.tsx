import { redirect } from "next/navigation";
import { getPageUserId } from "@/lib/page-auth";
import { SignOut } from "./SignOut";

export default async function DashboardPage() {
  if (!(await getPageUserId())) redirect("/login?resume");
  return (
    <main className="mx-auto flex min-h-dvh max-w-4xl flex-col gap-8 px-6 py-10">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold tracking-tight">Your projects</h1>
        <SignOut />
      </header>
      <p className="text-neutral-300">No projects yet.</p>
    </main>
  );
}
