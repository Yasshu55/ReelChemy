"use client";

import { buildSchedule, type EdlV1, mapSourceMsToOutputFrame, type View } from "@reelchemy/edl";
import type { PlayerRef } from "@remotion/player";
import { useMemo } from "react";
import type { EditStore } from "@/lib/edit-store";
import { button, heading, panel } from "./styles";

type Show = View["show"];

const ORDER = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth"];
/** Everybody, each person alone, and the whole picture. */
function choicesOf(count: number): [Show, string][] {
  const alone = (index: number) => (count === 2 ? (index === 0 ? "Left person" : "Right person") : `${ORDER[index]} from the left`);
  return [
    ["all", count === 2 ? "Both" : "Everybody"],
    ...Array.from({ length: count }, (_, index): [Show, string] => [index, alone(index)]),
    ["whole", "Whole picture"],
  ];
}
const time = (frame: number, fps: number) => `${Math.floor(frame / fps / 60)}:${String(Math.floor(frame / fps) % 60).padStart(2, "0")}`;

/** Who is shown in the parts of the video with more than one person. */
export function People({ edl, store, player }: { edl: EdlV1; store: EditStore; player: PlayerRef | null }) {
  const parts = useMemo(() => {
    const schedule = buildSchedule(edl.keepSegments);
    return (edl.views ?? []).flatMap((view) => {
      if (view.faces.length < 2) return [];
      // The start of a shot may be cut out. Then it begins with what is left.
      const start = [view.startMs, ...edl.keepSegments.map(({ startMs }) => startMs)]
        .filter((ms) => ms >= view.startMs && ms < view.endMs)
        .flatMap((ms) => mapSourceMsToOutputFrame(schedule, ms) ?? [])
        .sort((a, b) => a - b)[0];
      return start === undefined ? [] : [{ view, start }];
    });
  }, [edl]);
  if (parts.length === 0) return null;

  const show = (ids: string[], value: Show) => void store.edit("Change who is shown", { op: "set_view", viewIds: ids, show: value });
  const all = parts.map(({ view }) => view.id);
  return (
    <section aria-label="People" className={`${panel} flex flex-col gap-4`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className={`${heading} mr-auto`}>People</h2>
        <button type="button" className={button} onClick={() => show(all, "all")}>Everybody everywhere</button>
        <button type="button" className={button} onClick={() => show(all, "whole")}>Whole picture everywhere</button>
      </div>
      <ul className="flex max-h-72 flex-col gap-2 overflow-y-auto">
        {parts.map(({ view, start }) => {
          const at = time(start, edl.meta.fps);
          return (
            <li key={view.id} className="flex items-center justify-between gap-3 text-sm">
              <button type="button" className="tabular-nums underline" aria-label={`Go to ${at}`} onClick={() => player?.seekTo(start)}>{at}</button>
              <select
                aria-label={`Who is shown from ${at}`}
                className="rounded-lg border border-edge bg-page px-3 py-1.5"
                value={String(view.show)}
                onChange={(event) => {
                  const { value } = event.target;
                  show([view.id], value === "all" || value === "whole" ? value : Number(value));
                }}
              >
                {choicesOf(view.faces.length).map(([value, label]) => <option key={value} value={String(value)}>{label}</option>)}
              </select>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
