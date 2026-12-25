import Link from "next/link";
import { redirect } from "next/navigation";
import { cta, SiteHeader } from "@/components/Site";
import type { LoginError } from "@/lib/google";
import { getPageUserId } from "@/lib/page-auth";
import { ResumeSession } from "./ResumeSession";

const MESSAGES: Record<LoginError, string> = {
  cancelled: "Google sign-in was cancelled.",
  email_in_use: "That email already belongs to another account.",
  expired: "That sign-in attempt expired. Please try again.",
  google_failed: "Google sign-in failed. Please try again.",
  rate_limited: "Too many attempts. Please wait ten minutes and try again.",
};

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function LoginPage({ searchParams }: Props) {
  if (await getPageUserId()) redirect("/dashboard");
  const { error, resume } = await searchParams;
  const message = Object.entries(MESSAGES).find(([code]) => code === error)?.[1];
  return (
    <div className="flex min-h-dvh flex-col">
      <SiteHeader>
        <Link href="/" className="px-2 py-2 text-muted hover:text-ink">Back to home</Link>
      </SiteHeader>
      <main className="m-auto flex w-full max-w-md flex-col gap-6 px-4 py-12">
        <div className="flex flex-col gap-2">
          <h1 className="text-4xl font-extrabold tracking-[-0.03em]">Sign in</h1>
          <p className="text-muted">Use your Google account. If you are new, this also creates your account.</p>
        </div>
        {message && (
          <p role="alert" className="rounded-lg bg-bad/10 px-4 py-3 text-bad">
            {message}
          </p>
        )}
        {/* A plain link. next/link could prefetch it and start a login. */}
        <a
          href="/api/auth/google"
          className={`${cta} px-6 py-3.5 text-lg`}
        >
          Continue with Google
        </a>
        {resume !== undefined && <ResumeSession />}
      </main>
    </div>
  );
}
