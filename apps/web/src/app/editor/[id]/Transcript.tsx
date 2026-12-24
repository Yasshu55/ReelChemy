"use client";

import {
  buildSchedule,
  type EdlV1,
  placeWord,
  type WordToken,
} from "@reelchemy/edl";
import type { PlayerRef } from "@remotion/player";
import { memo, useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { EditStore } from "@/lib/edit-store";
import { getTranscriptRows } from "@/lib/transcript";
import { button, heading } from "./styles";
import { useDraft } from "./useDraft";

const EMPHASIS = [
  ["none", "None"],
  ["accent", "Accent"],
  ["hook", "Hook"],
] as const;
const COLOR = { none: "", accent: "text-yellow-300", hook: "font-bold text-yellow-300" };

/** The word being spoken. Renders again only when it changes. */
function useSpokenWord(edl: EdlV1, player: PlayerRef | null): string | null {
  const starts = useMemo(() => {
    const schedule = buildSchedule(edl.keepSegments);
    return edl.words.flatMap((word) => {
      const placed = placeWord(schedule, word);
      return placed ? [{ id: word.id, startFrame: placed.startFrame }] : [];
    });
  }, [edl]);
  const subscribe = useCallback(
    (notify: () => void) => {
      player?.addEventListener("frameupdate", notify);
      return () => player?.removeEventListener("frameupdate", notify);
    },
    [player],
  );
  return useSyncExternalStore(
    subscribe,
    () => {
      const frame = player?.getCurrentFrame() ?? -1;
      return starts.findLast((word) => word.startFrame <= frame)?.id ?? null;
    },
    () => null,
  );
}

export function Transcript({
  edl,
  store,
  player,
}: {
  edl: EdlV1;
  store: EditStore;
  player: PlayerRef | null;
}) {
  const rows = useMemo(() => getTranscriptRows(edl), [edl]);
  const spoken = useSpokenWord(edl, player);
  // Two word IDs. Everything between them is selected.
  const [selection, setSelection] = useState<[string, string] | null>(null);

  const selected = useMemo(() => {
    if (!selection) return [];
    const [a = -1, b = -1] = selection
      .map((id) => edl.words.findIndex((word) => word.id === id))
      .sort((x, y) => x - y);
    return a < 0 ? [] : edl.words.slice(a, b + 1);
  }, [edl, selection]);
  const selectedIds = useMemo(() => new Set(selected.map(({ id }) => id)), [selected]);

  const choose = useCallback(
    (word: WordToken, extend: boolean) => {
      setSelection((before) => [extend && before ? before[0] : word.id, word.id]);
      const placed = placeWord(buildSchedule(edl.keepSegments), word);
      if (placed) player?.seekTo(placed.startFrame);
    },
    [edl, player],
  );

  const fillers = edl.words.filter((word) => word.isFiller);
  const keptFillers = fillers.filter((word) => !word.deleted);
  return (
    <section aria-label="Transcript" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className={heading}>Transcript</h2>
        {fillers.length > 0 && (
          <button
            type="button"
            className={button}
            onClick={() => {
              const deleted = keptFillers.length > 0;
              const words = deleted ? keptFillers : fillers;
              void store.edit(
                deleted ? "Remove filler words" : "Restore filler words",
                { op: "toggle_words_deleted", wordIds: words.map(({ id }) => id), deleted },
              );
            }}
          >
            {keptFillers.length > 0
              ? `Remove ${keptFillers.length} filler ${keptFillers.length === 1 ? "word" : "words"}`
              : "Restore filler words"}
          </button>
        )}
      </div>
      <WordTools
        // A fresh form for each selection and saved text.
        key={selected.map(({ id, text }) => `${id}:${text}`).join()}
        selected={selected}
        store={store}
        isSignature={edl.captionStyle.preset === "signature"}
      />
      {edl.words.length === 0 && (
        <p className="text-sm text-neutral-300">No speech was found in this video.</p>
      )}
      <ol className="flex flex-col gap-1">
        {rows.map((row, index) => (
          <li
            key={row.id}
            aria-label={`Part ${index + 1}`}
            className="group flex items-start gap-3 rounded-lg px-2 py-1 hover:bg-neutral-900"
          >
            <p className={`min-w-0 flex-1 leading-8 ${row.cut ? "opacity-50" : ""}`}>
              {row.words.length === 0 && (
                <span className="text-sm text-neutral-400">
                  No words, {((row.endMs - row.startMs) / 1_000).toFixed(1)} s
                </span>
              )}
              {row.words.map((word) => (
                <Word
                  key={word.id}
                  word={word}
                  cut={row.cut}
                  selected={selectedIds.has(word.id)}
                  spoken={spoken === word.id}
                  onChoose={choose}
                />
              ))}
            </p>
            <RemoveButton
              label={row.cut ? `Restore part ${index + 1}` : `Remove part ${index + 1}`}
              uncertain={!row.cut && row.words.some(isUncertain)}
              onConfirm={() =>
                void store.edit(row.cut ? "Restore a part" : "Remove a part", {
                  op: "set_segment_deleted",
                  segmentId: row.id,
                  deleted: !row.cut,
                })
              }
            >
              {row.cut ? "Restore" : "Remove"}
            </RemoveButton>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Its times are a guess, so a cut there can clip a neighbor. SPEC.md §7.2 */
const isUncertain = (word: WordToken) =>
  word.timing === "interpolated" && !word.deleted;

const Word = memo(function Word({
  word,
  cut,
  selected,
  spoken,
  onChoose,
}: {
  word: WordToken;
  cut: boolean;
  selected: boolean;
  spoken: boolean;
  onChoose: (word: WordToken, extend: boolean) => void;
}) {
  const removed = word.deleted || cut;
  return (
    <>
      <button
        type="button"
        aria-pressed={selected}
        title={word.timing === "interpolated" ? "The timing of this word is estimated" : undefined}
        onClick={(event) => onChoose(word, event.shiftKey)}
        className={`rounded px-1 ${COLOR[word.emphasis]} ${word.lettering === "script" ? "font-script text-xl" : ""} ${
          selected ? "bg-blue-700" : spoken ? "bg-neutral-700" : "hover:bg-neutral-800"
        } ${removed ? "text-neutral-400 line-through" : ""} ${
          word.timing === "interpolated" ? "underline decoration-dotted underline-offset-4" : ""
        }`}
      >
        {word.text}
        {removed && <span className="sr-only"> (removed)</span>}
      </button>{" "}
    </>
  );
});

function RemoveButton({
  label,
  uncertain,
  onConfirm,
  children,
}: {
  label: string;
  uncertain: boolean;
  onConfirm: () => void;
  children: string;
}) {
  const [asking, setAsking] = useState(false);
  if (asking && uncertain) {
    return (
      <span role="alert" className="flex items-center gap-2 text-sm text-yellow-200">
        The timing here is estimated, so the cut may be off.
        <button
          type="button"
          className={button}
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
        >
          Remove anyway
        </button>
        <button type="button" className={button} onClick={() => setAsking(false)}>
          Cancel
        </button>
      </span>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      className={`${button} shrink-0`}
      onClick={() => (uncertain ? setAsking(true) : onConfirm())}
    >
      {children}
    </button>
  );
}

function WordTools({
  selected,
  store,
  isSignature,
}: {
  selected: WordToken[];
  store: EditStore;
  /** Only this look draws handwriting. */
  isSignature: boolean;
}) {
  const [first] = selected;
  const [text, setText] = useState(first?.text ?? "");
  if (!first) {
    return (
      <p className="text-sm text-neutral-300">
        Click a word to edit it. Shift-click another to select everything between.
      </p>
    );
  }
  const wordIds = selected.map(({ id }) => id);
  const remove = selected.some((word) => !word.deleted);
  const shared = selected.every((word) => word.emphasis === first.emphasis);
  const isWritten = selected.every((word) => word.lettering === "script");
  const isStyled = selected.some((word) => word.emphasis !== "none" || word.lettering === "script");
  const trimmed = text.trim();
  return (
    <div
      role="group"
      aria-label="Selected words"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-neutral-800 p-3"
    >
      {selected.length === 1 ? (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!trimmed || trimmed === first.text) return;
            void store.edit("Change a word", {
              op: "update_word_text",
              wordId: first.id,
              text: trimmed,
            });
          }}
        >
          <input
            aria-label="Word text"
            value={text}
            maxLength={64}
            dir="auto"
            onChange={(event) => setText(event.target.value)}
            className="w-40 rounded-lg border border-neutral-700 bg-transparent px-3 py-1.5 text-sm"
          />
          <button type="submit" className={button} disabled={!trimmed || trimmed === first.text}>
            Save text
          </button>
        </form>
      ) : (
        <span className="text-sm">{selected.length} words selected</span>
      )}
      <RemoveButton
        label={remove ? "Remove words" : "Restore words"}
        uncertain={remove && selected.some(isUncertain)}
        onConfirm={() =>
          void store.edit(remove ? "Remove words" : "Restore words", {
            op: "toggle_words_deleted",
            wordIds,
            deleted: remove,
          })
        }
      >
        {remove ? "Remove" : "Restore"}
      </RemoveButton>
      <Emphasis
        key={wordIds.join()}
        saved={shared ? first.emphasis : ""}
        onChoose={(emphasis) =>
          store.edit("Change emphasis", { op: "set_word_emphasis", wordIds, emphasis })
        }
      />
      {isSignature && (
        <button
          type="button"
          className={button}
          aria-pressed={isWritten}
          onClick={() =>
            void store.edit(isWritten ? "Stop using handwriting" : "Use handwriting", {
              op: "set_word_lettering",
              wordIds,
              lettering: isWritten ? "sans" : "script",
            })
          }
        >
          Handwriting
        </button>
      )}
      {isStyled && (
        <button
          type="button"
          className={button}
          onClick={() =>
            void store.edit(
              "Clear the look of words",
              { op: "set_word_emphasis", wordIds, emphasis: "none" },
              { op: "set_word_lettering", wordIds, lettering: "sans" },
            )
          }
        >
          Clear
        </button>
      )}
    </div>
  );
}

function Emphasis({
  saved,
  onChoose,
}: {
  /** Empty if the words differ. */
  saved: WordToken["emphasis"] | "";
  onChoose: (emphasis: WordToken["emphasis"]) => Promise<void>;
}) {
  const [current, choose] = useDraft<WordToken["emphasis"] | "">(saved, async (value) => {
    if (value !== "") await onChoose(value);
  });
  return (
    <label className="flex items-center gap-2 text-sm">
      Emphasis
      <select
        value={current}
        onChange={(event) => choose(event.target.value as WordToken["emphasis"])}
        className="rounded-lg border border-neutral-700 bg-neutral-950 px-2 py-1.5"
      >
        {current === "" && (
          <option value="" disabled>
            Mixed
          </option>
        )}
        {EMPHASIS.map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
