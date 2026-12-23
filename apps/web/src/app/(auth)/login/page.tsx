import { redirect } from "next/navigation";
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
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 px-6">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-neutral-300">Use your Google account to continue.</p>
      </div>
      {message && (
        <p role="alert" className="rounded-lg bg-red-950 px-4 py-3 text-red-200">
          {message}
        </p>
      )}
      {/* A plain link. next/link could prefetch it and start a login. */}
      <a
        href="/api/auth/google"
        className="rounded-lg bg-white px-4 py-3 text-center font-medium text-neutral-950 hover:bg-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
      >
        Continue with Google
      </a>
      {resume !== undefined && <ResumeSession />}
    </main>
  );
}
