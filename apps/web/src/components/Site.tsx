import Link from "next/link";
import type { ReactNode } from "react";

/** The one main action of a page. */
export const cta =
  "inline-flex items-center justify-center rounded-full bg-accent font-semibold text-on-accent transition-colors hover:bg-accent-strong";

export function Logo() {
  return (
    <Link href="/" aria-label="ReelChemy home" className="flex shrink-0 items-center gap-2 text-lg font-extrabold tracking-tight">
      <svg aria-hidden viewBox="0 0 32 32" className="size-7">
        <path className="fill-accent" d="M11 2h10a1.5 1.5 0 0 1 0 3v6.2l7.6 13.2A3.7 3.7 0 0 1 25.4 30H6.6a3.7 3.7 0 0 1-3.2-5.6L11 11.2V5a1.5 1.5 0 0 1 0-3z" />
        <path className="fill-on-accent" d="M13 15.8v9.4l8-4.7z" />
      </svg>
      ReelChemy
    </Link>
  );
}

const SECTIONS = [
  { href: "/#how", label: "How it works" },
  { href: "/#edits", label: "What it edits" },
  { href: "/#questions", label: "Questions" },
];

/** On every page but the editor. `children` are the actions on the right. */
export function SiteHeader({ children, sections = false }: { children: ReactNode; sections?: boolean }) {
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-page/90 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-4 px-4 sm:px-6">
        <Logo />
        {sections && (
          <nav aria-label="Sections" className="ml-6 hidden gap-6 text-sm font-medium md:flex">
            {SECTIONS.map(({ href, label }) => (
              <Link key={href} href={href} className="text-muted hover:text-ink">
                {label}
              </Link>
            ))}
          </nav>
        )}
        <nav aria-label="Account" className="ml-auto flex items-center gap-2 text-sm font-medium whitespace-nowrap sm:gap-4">
          {children}
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line text-sm text-muted">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-8 gap-y-3 px-4 py-8 sm:px-6">
        <p>ReelChemy</p>
        <p>
          Stock clips:{" "}
          <a href="https://coverr.co" target="_blank" rel="noreferrer" className="underline hover:text-ink">Videos by Coverr</a>
          {" and "}
          <a href="https://commons.wikimedia.org" target="_blank" rel="noreferrer" className="underline hover:text-ink">Wikimedia Commons</a>
        </p>
      </div>
    </footer>
  );
}
