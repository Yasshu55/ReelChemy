import type { ClipSearch } from "@/lib/footage";
import { describeClip } from "@/lib/run-progress";

const LABEL = { chosen: "Chosen", rejected: "Rejected", unseen: "Not loaded" } as const;

/** What Wikimedia had for each clip of the plan, and what the AI made of it. */
export function FoundClips({ clips }: { clips: readonly ClipSearch[] }) {
  if (clips.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">What Wikimedia found</summary>
      <ul className="mt-3 flex flex-col gap-5">
        {clips.map((clip, index) => (
          <li key={index} aria-label={clip.search} className="flex flex-col gap-2">
            <p className="font-medium">Searched for “{clip.search}”</p>
            {clip.says && <p className="text-muted">While you say: “{clip.says}”</p>}
            <p className="text-muted">{describeClip(clip)}</p>
            {clip.options.length > 0 && (
              <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {clip.options.map(({ title, stillUrl, pageUrl, isVideo, state }) => (
                  <li key={pageUrl}>
                    <a href={pageUrl} target="_blank" rel="noreferrer" title={title} className="flex flex-col gap-1">
                      {/* Straight from Wikimedia, only for a look. The video uses its own copy. */}
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={stillUrl} alt={title} loading="lazy" referrerPolicy="no-referrer" className={`aspect-16/9 w-full rounded-lg border-2 bg-raised object-cover ${state === "chosen" ? "border-good" : "border-line opacity-70"}`} />
                      <span className={state === "chosen" ? "text-good" : "text-muted"}>{LABEL[state]}, {isVideo ? "video" : "photo"}</span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
