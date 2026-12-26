"use client";

import { useState } from "react";
import { type Credit, creditLines } from "@/lib/run-progress";

/** The makers of the library files in a video, ready to copy into a post. */
export function CreditList({ credits }: { credits: readonly Credit[] }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(creditLines(credits));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="flex flex-col gap-1 text-sm text-muted">
      <ul>
        {credits.map(({ credit, url }) => (
          <li key={`${credit} ${url}`} className="break-words">
            {url ? (
              <a href={url} target="_blank" rel="noreferrer" className="underline">{credit}</a>
            ) : (
              credit
            )}
          </li>
        ))}
      </ul>
      <button type="button" className="self-start underline" onClick={() => void copy()}>
        {copied ? "Copied" : "Copy credits"}
      </button>
    </div>
  );
}
