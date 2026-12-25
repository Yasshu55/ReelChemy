import { type EdlV1, giantStretches } from "@reelchemy/edl";
import { useEffect, useMemo, useState } from "react";
import type { CutoutsView } from "@/lib/cutouts";
import { sessionClient } from "@/lib/session-client";

const POLL_MS = 5_000;
const NONE: CutoutsView = { isRunning: false, cutouts: [] };

/**
 * The outlines of the speaker, for words behind them. Asked for when the saved
 * edit has such words. Until they are there the words are in front.
 *
 * @param masterUrl a new one means that the links have expired
 */
export function useCutouts(projectId: string, saved: EdlV1, masterUrl: string): CutoutsView {
  const wanted = useMemo(() => JSON.stringify(giantStretches(saved)), [saved]);
  const [view, setView] = useState<CutoutsView & { masterUrl?: string }>(NONE);
  useEffect(() => {
    if (wanted === "[]") {
      setView(NONE);
      return;
    }
    let [isGone, timer] = [false, undefined as ReturnType<typeof setTimeout> | undefined];
    const ask = async () => {
      let next: CutoutsView | null = null;
      try {
        const response = await sessionClient().apiFetch(`/api/projects/${projectId}/cutouts`, { method: "POST" });
        if (response.ok) next = (await response.json()) as CutoutsView;
      } catch {
        // The words stay in front.
      }
      if (isGone) return;
      // The same videos keep their links, so that the player does not load them again.
      setView((before) => {
        if (!next) return { ...before, isRunning: false };
        const keep = before.cutouts.length === next.cutouts.length && JSON.stringify(before.cutouts.map(({ parts }) => parts)) === JSON.stringify(next.cutouts.map(({ parts }) => parts));
        return { isRunning: next.isRunning, cutouts: keep && before.masterUrl === masterUrl ? before.cutouts : next.cutouts, masterUrl };
      });
      if (next?.isRunning) timer = setTimeout(() => void ask(), POLL_MS);
    };
    void ask();
    return () => {
      isGone = true;
      clearTimeout(timer);
    };
  }, [projectId, wanted, masterUrl]);
  return view;
}
