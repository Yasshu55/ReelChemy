"use client";

import type { EdlV1 } from "@reelchemy/edl";
import { CreditList } from "@/components/CreditList";
import type { EditStore } from "@/lib/edit-store";
import { creditsOf } from "@/lib/run-progress";
import { heading, panel } from "./styles";
import type { Assets } from "./useAssets";
import { useDraft } from "./useDraft";

/** Who made the photos and clips from the library. Only if the video shows any. */
export function Credits({ edl, store, images }: { edl: EdlV1; store: EditStore; images: Assets }) {
  const credits = creditsOf({ assets: images.assets, current: { edl } });
  const [isShown, choose] = useDraft(edl.showCredits ?? false, (show) =>
    store.edit(show ? "Show credits" : "Hide credits", { op: "set_credits", show }),
  );
  if (credits.length === 0 && !isShown) return null;
  return (
    <section aria-label="Credits" className={`${panel} flex flex-col gap-3`}>
      <h2 className={heading}>Credits</h2>
      {credits.length > 0 && <CreditList credits={credits} />}
      <label className="flex items-center justify-between gap-3 text-sm">
        Show them in the last seconds of the video
        <input type="checkbox" className="size-4 accent-accent" checked={isShown} onChange={(event) => choose(event.target.checked)} />
      </label>
      <p className="text-sm text-muted">
        A CC BY licence asks for the credit wherever you publish the video. If you do not show it in the video, put it in the text of your post.
      </p>
    </section>
  );
}
