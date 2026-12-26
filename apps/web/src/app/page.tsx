import Link from "next/link";
import type { ReactNode } from "react";
import { Demo } from "@/components/Demo";
import { cta, SiteFooter, SiteHeader } from "@/components/Site";
import { getPageUserId } from "@/lib/page-auth";

const STEPS = [
  { title: "Drop in your recording", text: "One take, straight from your phone. Add screenshots or photos if you want them shown as proof." },
  { title: "Leave it alone", text: "ReelChemy listens to every word, plans the edit and renders it. You can close the page meanwhile." },
  { title: "Download or adjust", text: "The finished MP4 waits on your dashboard. Open the editor if something should be different." },
];

const EDITS = [
  { title: "Captions", text: "Word by word, with the phrase that matters in color or handwriting." },
  { title: "Pauses and retakes", text: "Dead air goes. Repeated starts go too, and doubtful cuts are left for you to decide." },
  { title: "Your pictures as evidence", text: "A screenshot appears when you talk about it, with the right spot circled." },
  { title: "Motion graphics", text: "Bars, counters, lists and cards, built only from the numbers and words you said." },
  { title: "Stock clips", text: "Footage that matches your sentence, with the credits ready to copy." },
  { title: "Your own music", text: "Add a track in the editor. It gets quieter by itself while you speak." },
];

const QUESTIONS = [
  { ask: "What can I upload?", answer: "An MP4, MOV or WebM file of one person talking, up to 5 minutes and 500 MB." },
  { ask: "What do I get back?", answer: "An MP4 in 1080 × 1920 for Reels, Shorts and TikTok, or in 1920 × 1080 for YouTube." },
  { ask: "How long does it take?", answer: "About ten minutes for a short clip. A recording of several minutes can take an hour or more, because the edit is planned, checked and looked at before you get it." },
  { ask: "Can I change the result?", answer: "Yes. Fix words, captions, pauses and scenes yourself, or type what you want. Every change can be undone." },
  { ask: "How long are my videos kept?", answer: "Seven days. After that the recording and the finished video are deleted, so download what you want to keep." },
];

export default async function HomePage() {
  const signedIn = (await getPageUserId()) !== null;
  return (
    <>
      <SiteHeader sections>
        {signedIn ? (
          <Link href="/dashboard" className={`${cta} px-4 py-2`}>Dashboard</Link>
        ) : (
          <>
            {/* Signs a returning user in without another click, if it can. */}
            <Link href="/login?resume" className="px-2 py-2 text-muted hover:text-ink">Log in</Link>
            <Link href="/dashboard" className={`${cta} px-4 py-2`}>Get started</Link>
          </>
        )}
      </SiteHeader>
      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-4 py-12 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:py-16">
          <div className="flex flex-col items-start gap-6">
            <h1 className="text-[clamp(2.75rem,7vw,5rem)] leading-[0.98] font-extrabold tracking-[-0.045em] text-balance">
              Just <span aria-hidden className="struck font-medium text-muted">um,</span> talk. We’ll make the reel.
            </h1>
            <p className="max-w-lg text-lg leading-relaxed text-muted">
              Upload a raw video of yourself talking. ReelChemy cuts the pauses and stumbles, adds captions and graphics, and hands back a finished video, vertical or horizontal.
            </p>
            <Link href="/dashboard" className={`${cta} px-7 py-3.5 text-lg`}>
              Make a video
            </Link>
          </div>
          <Demo />
        </section>

        <section id="how" aria-labelledby="how-title" className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <Title id="how-title">You record. The rest is waiting.</Title>
          <ol className="mt-10 grid gap-8 md:grid-cols-3">
            {STEPS.map(({ title, text }, index) => (
              <li key={title} className="border-t-2 border-ink pt-5">
                <h3 className="text-xl font-bold">{index + 1}. {title}</h3>
                <p className="mt-2 leading-relaxed text-muted">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="script-title" className="studio bg-page py-20 text-ink">
          <div className="mx-auto grid max-w-6xl gap-12 px-4 sm:px-6 lg:grid-cols-[1.2fr_1fr]">
            <div>
              <Title id="script-title">It edits what you said, not just the footage.</Title>
              <p className="mt-8 text-2xl leading-[1.7] font-semibold sm:text-3xl sm:leading-[1.7]">
                Invoices ate <Script>my evenings.</Script> Every single week.{" "}
                <del className="font-medium text-muted decoration-accent decoration-2">It took me forty,</del> it took me <Mark>forty minutes</Mark> per batch. Now it takes <Mark>ten minutes.</Mark> That’s <Mark>thirty minutes</Mark> saved. I got my <Script>evenings back.</Script>
              </p>
            </div>
            <dl className="divide-y divide-line self-end border-y border-line">
              <Change name="Cut">The first “It took me forty”. It was a false start.</Change>
              <Change name="Kept">“Every single week.” The repetition is the point.</Change>
              <Change name="Drawn">A chart of 40 and 10 minutes, with the 30 that is left over.</Change>
              <Change name="Written">“My evenings”, by hand, at the start and at the end.</Change>
            </dl>
          </div>
        </section>

        <section id="edits" aria-labelledby="edits-title" className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <Title id="edits-title">What goes into an edit</Title>
          <dl className="mt-10 grid gap-x-12 sm:grid-cols-2">
            {EDITS.map(({ title, text }) => (
              <div key={title} className="border-t border-edge py-6">
                <dt className="text-lg font-bold">{title}</dt>
                <dd className="mt-1 leading-relaxed text-muted">{text}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section id="questions" aria-labelledby="questions-title" className="mx-auto grid max-w-6xl gap-8 px-4 pb-20 sm:px-6 lg:grid-cols-[1fr_1.6fr]">
          <Title id="questions-title">Questions</Title>
          <div className="divide-y divide-line border-y border-line">
            {QUESTIONS.map(({ ask, answer }) => (
              <details key={ask} className="group py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-lg font-semibold [&::-webkit-details-marker]:hidden">
                  {ask}
                  <span aria-hidden className="text-2xl leading-none text-accent transition-transform group-open:rotate-45">+</span>
                </summary>
                <p className="mt-2 max-w-prose leading-relaxed text-muted">{answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-6 rounded-3xl bg-accent px-6 py-10 text-on-accent sm:px-12">
            <h2 className="text-3xl font-extrabold tracking-tight text-balance sm:text-4xl">Got a take on your phone?</h2>
            <Link href="/dashboard" className="rounded-full bg-surface px-7 py-3.5 text-lg font-semibold text-ink hover:bg-raised focus-visible:outline-on-accent">
              Make a video
            </Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}

function Title({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="max-w-2xl text-3xl font-extrabold tracking-[-0.03em] text-balance sm:text-5xl">
      {children}
    </h2>
  );
}

/** The two ways a caption stresses a phrase. */
function Mark({ children }: { children: ReactNode }) {
  return <span className="rounded-sm bg-accent box-decoration-clone px-1.5 text-on-accent">{children}</span>;
}
function Script({ children }: { children: ReactNode }) {
  return <span className="font-script text-[1.35em] leading-none font-bold text-accent">{children}</span>;
}

function Change({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5rem_1fr] gap-4 py-4">
      <dt className="font-bold">{name}</dt>
      <dd className="text-muted">{children}</dd>
    </div>
  );
}
