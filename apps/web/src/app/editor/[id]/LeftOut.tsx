"use client";

import { useState } from "react";
import type { EditorSnapshot, EditStore } from "@/lib/edit-store";
import type { Project } from "@/lib/project-client";
import { phrasesOf } from "@/lib/review";
import { button, heading } from "./styles";

type Cut = NonNullable<Project["run"]>["leftOut"][number];

/** The words that a cut would still remove. */
function openWords({ operations }: Cut, { saved }: EditorSnapshot): ReadonlySet<string> {
  const wanted = new Set(operations.flatMap((one) => (one.op === "toggle_words_deleted" && one.deleted ? one.wordIds : [])));
  return new Set(saved.current.edl.words.filter(({ id, deleted }) => wanted.has(id) && !deleted).map(({ id }) => id));
}

/** Cuts that the automatic edit was not sure about. The user decides. */
export function LeftOut({ project, snapshot, store }: { project: Project; snapshot: EditorSnapshot; store: EditStore }) {
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const cuts = (project.run?.leftOut ?? [])
    .map((cut) => ({ cut, words: openWords(cut, snapshot) }))
    .filter(({ cut, words }) => words.size > 0 && !kept.has(cut.id));
  if (cuts.length === 0) return null;
  return (
    <section aria-label="Cuts to decide" className="flex flex-col gap-3">
      <h2 className={heading}>Cuts to decide</h2>
      <p className="text-sm text-neutral-300">The AI was not sure about these, so the words are still in your video.</p>
      <ul className="flex flex-col gap-3">
        {cuts.map(({ cut, words }) => (
          <li key={cut.id} className="flex flex-col gap-2 rounded-lg border border-yellow-600 p-3 text-sm">
            <p className="font-medium break-words">{phrasesOf(snapshot.saved.current.edl.words, words).map((phrase) => `“${phrase}”`).join(" … ")}</p>
            <p className="break-words text-neutral-300">{cut.reason}</p>
            <div className="flex gap-2">
              <button
                type="button"
                className={button}
                disabled={snapshot.pending > 0}
                onClick={() => void store.edit("Cut words", { op: "toggle_words_deleted", wordIds: [...words], deleted: true })}
              >
                Cut it
              </button>
              <button type="button" className={button} onClick={() => setKept((old) => new Set(old).add(cut.id))}>
                Keep it
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
