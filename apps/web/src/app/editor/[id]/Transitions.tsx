"use client";

import { type EdlV1, type Scene, sceneStatus, TRANSITIONS } from "@reelchemy/edl";
import { useMemo } from "react";
import type { EditStore } from "@/lib/edit-store";
import { formatFrame } from "@/lib/playhead";
import { TRANSITION_NAMES } from "@/lib/review";
import { heading, panel } from "./styles";
import { useDraft } from "./useDraft";

const USUAL = "usual";

/** How each graphic comes into the picture. */
export function Transitions({ edl, store }: { edl: EdlV1; store: EditStore }) {
  const scenes = useMemo(() => {
    const status = sceneStatus(edl);
    return (edl.scenes ?? []).flatMap((scene) => {
      const state = status.get(scene.id);
      return state?.active ? [{ scene, startFrame: state.startFrame }] : [];
    });
  }, [edl]);
  if (scenes.length === 0) return null;
  return (
    <section aria-label="Transitions" className={`${panel} flex flex-col gap-3`}>
      <h2 className={heading}>Transitions</h2>
      <ul className="flex flex-col gap-2">
        {scenes.map(({ scene, startFrame }) => (
          <Row key={scene.id} scene={scene} startFrame={startFrame} store={store} />
        ))}
      </ul>
    </section>
  );
}

function Row({ scene, startFrame, store }: { scene: Scene; startFrame: number; store: EditStore }) {
  const [value, choose] = useDraft<string>(scene.transition ?? USUAL, (next) =>
    store.edit("Change transition", {
      op: "update_scene",
      id: scene.id,
      patch: { transition: TRANSITIONS.find((name) => name === next) ?? null },
    }),
  );
  return (
    <li>
      <label className="flex items-center justify-between gap-3 text-sm">
        <span className="min-w-0 truncate">
          <span className="tabular-nums text-muted">{formatFrame(startFrame)}</span> {scene.purpose}
        </span>
        <select value={value} onChange={(event) => choose(event.target.value)} className="shrink-0 rounded-lg border border-edge bg-surface px-2 py-1">
          <option value={USUAL}>Usual move</option>
          {TRANSITIONS.map((name) => (
            <option key={name} value={name}>
              {TRANSITION_NAMES[name]}
            </option>
          ))}
        </select>
      </label>
    </li>
  );
}
