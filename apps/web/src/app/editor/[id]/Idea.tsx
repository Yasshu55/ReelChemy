"use client";

import { type Group, isSaidAgain, type Plan, removedWords, sceneOf } from "@reelchemy/editorial";
import { type EdlV1, placeWords, type WordToken } from "@reelchemy/edl";
import { stageOf } from "@reelchemy/remotion";
import { useState } from "react";
import { MAX_PROMPT_LENGTH } from "@/lib/limits";
import type { IdeaChange } from "@/lib/proposal-client";
import { describeCaptions, describeScene, type Line, possibleChanges, wordsOf } from "@/lib/review";
import { Sample } from "./Sample";
import { button } from "./styles";
import type { Assets } from "./useAssets";

/** Words around a cut, so that it can be judged. */
const CONTEXT_WORDS = 4;

interface IdeaProps {
  group: Group;
  title: string;
  /** The saved video, and the one with the chosen cuts and captions. */
  saved: EdlV1;
  edited: EdlV1;
  images: Assets;
  isChosen: boolean;
  onToggle: () => void;
  /** Only for ideas that change what is heard. */
  onListen: ((which: "before" | "after") => void) | null;
  onChange: (change: IdeaChange) => void;
  /** Another request is running. */
  isBusy: boolean;
  isChanging: boolean;
  problem: string | null;
}

export function Idea(props: IdeaProps) {
  const { group, title, saved, edited, images, isChosen, onToggle, onListen, onChange, isBusy, isChanging, problem } = props;
  const scene = sceneOf(group);
  const nameOf = (id: string) => images.assets.find((asset) => asset.id === id)?.description ?? "a removed picture";
  const lines: Line[] = scene ? describeScene(scene, edited, nameOf) : group.kind === "captions" ? describeCaptions(group, edited) : [];
  return (
    <li
      aria-label={title}
      aria-busy={isChanging}
      className={`flex flex-col gap-3 rounded-lg border p-3 ${group.uncertain ? "border-warn" : "border-edge"}`}
    >
      <div className="flex gap-3">
        {scene && <Sample scene={scene} stage={stageOf(edited.meta, edited.style)} pictures={images.pictures} />}
        <div className={`flex min-w-0 flex-1 flex-col gap-2 text-sm ${isChosen ? "" : "opacity-60"}`}>
          <h3 className="font-semibold">
            {title}
            {scene && <span className="font-normal"> · {scene.purpose}</span>}
          </h3>
          {scene ? (
            <Excerpt words={wordsOf(scene, edited)} isSignature={edited.captionStyle.preset === "signature"} />
          ) : (
            group.kind === "cut" && <CutWords group={group} edl={saved} />
          )}
          <p className="break-words">{group.reason}</p>
          {lines.length > 0 && (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-muted">
              {lines.map(({ label, text }) => (
                <div key={label} className="contents">
                  <dt className="text-muted">{label}</dt>
                  <dd className="break-words">{text}</dd>
                </div>
              ))}
            </dl>
          )}
          {!scene && group.kind === "scene" && <p className="text-muted">Takes out a scene that is in your video now.</p>}
        </div>
      </div>
      {group.uncertain && (
        <p className="text-sm text-warn">
          {group.kind !== "cut"
            ? "The AI is not sure about this one."
            : isSaidAgain(group, saved)
              ? "Please listen first. The AI is not sure about this cut."
              : "Please listen first. You do not say these words again, so they would be gone."}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className={`${button} flex cursor-pointer items-center gap-2`}>
          <input type="checkbox" checked={isChosen} onChange={onToggle} className="accent-accent" />
          {group.kind === "cut" ? "Use this cut" : "Use this idea"}
        </label>
        {onListen && (
          <>
            <button type="button" className={button} onClick={() => onListen("before")}>
              Hear it now
            </button>
            <button type="button" className={button} onClick={() => onListen("after")}>
              Hear the cut
            </button>
          </>
        )}
        {scene && <Changes key={JSON.stringify(scene)} group={group} images={images} disabled={isBusy} onChange={onChange} />}
        <span role="status" className="text-sm text-muted">
          {isChanging ? "Changing this idea…" : ""}
        </span>
      </div>
      {problem && (
        <p role="alert" className="text-sm text-bad">
          {problem}
        </p>
      )}
    </li>
  );
}

function Changes({ group, images, disabled, onChange }: {
  group: Group;
  images: Assets;
  disabled: boolean;
  onChange: (change: IdeaChange) => void;
}) {
  const [isAsking, setAsking] = useState(false);
  const [wish, setWish] = useState("");
  const possible = possibleChanges(group, images.assets.filter(({ status, isRemoved, kind }) => status === "ready" && !isRemoved && kind !== "music"));
  if (!possible) return null;
  return (
    <>
      {possible.corner && (
        <button type="button" className={button} disabled={disabled} onClick={() => onChange({ change: "speaker_corner" })}>
          Keep me in the corner
        </button>
      )}
      {possible.speakerOnly && (
        <button type="button" className={button} disabled={disabled} onClick={() => onChange({ change: "speaker_only" })}>
          Speaker only
        </button>
      )}
      {possible.images.length > 0 && (
        <select
          aria-label="Swap the picture"
          value=""
          disabled={disabled}
          onChange={(event) => onChange({ change: "swap_asset", assetId: event.target.value })}
          className="max-w-48 rounded-lg border border-edge bg-page px-2 py-1.5 text-sm disabled:opacity-50"
        >
          <option value="" disabled>
            Swap the picture
          </option>
          {possible.images.map(({ id }) => (
            <option key={id} value={id}>
              {images.assets.find((asset) => asset.id === id)?.description}
            </option>
          ))}
        </select>
      )}
      <button type="button" className={button} aria-expanded={isAsking} disabled={disabled} onClick={() => setAsking(!isAsking)}>
        Try another idea
      </button>
      {isAsking && (
        <form
          className="flex w-full gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onChange({ change: "another_idea", instruction: wish.trim() });
          }}
        >
          <input
            aria-label="What would you like instead?"
            placeholder="What would you like instead? You can leave this empty"
            maxLength={MAX_PROMPT_LENGTH}
            value={wish}
            disabled={disabled}
            onChange={(event) => setWish(event.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-edge bg-transparent px-3 py-1.5 text-sm"
          />
          <button type="submit" className={button} disabled={disabled}>
            Ask
          </button>
        </form>
      )}
    </>
  );
}

/** What is said in a scene, with the words that stand out. */
function Excerpt({ words, isSignature }: { words: readonly WordToken[]; isSignature: boolean }) {
  if (words.length === 0) return <p className="text-muted">The words of this scene are cut.</p>;
  return (
    <p className="break-words">
      “
      {words.map(({ id, text, emphasis, lettering }, index) => (
        <span key={id}>
          {index > 0 && " "}
          <span
            className={`${emphasis === "none" ? "" : "font-semibold text-warn"} ${isSignature && lettering === "script" ? "font-script text-lg" : ""}`}
          >
            {text}
          </span>
        </span>
      ))}
      ”
    </p>
  );
}

/** The words that go or come back, between those around them. */
function CutWords({ group, edl }: { group: Group; edl: EdlV1 }) {
  const removed = new Set(removedWords(group));
  const restored = new Set(
    group.operations.flatMap((one) => (one.op === "toggle_words_deleted" && !one.deleted ? one.wordIds : [])),
  );
  const heard = new Set(placeWords(edl).map(({ word }) => word.id));
  const words = edl.words.filter(({ id }) => heard.has(id) || restored.has(id));
  const isChanged = ({ id }: WordToken) => removed.has(id) || restored.has(id);
  const shown = words.map((_, index) =>
    words.slice(Math.max(0, index - CONTEXT_WORDS), index + CONTEXT_WORDS + 1).some(isChanged),
  );
  if (!shown.includes(true)) return <p className="text-muted">Keeps a pause that would be cut.</p>;
  return (
    <p className="break-words">
      {words.map((word, index) => {
        if (!shown[index]) return shown[index - 1] || (index === 0 && shown.includes(true)) ? <span key={word.id}>… </span> : null;
        if (removed.has(word.id)) {
          return (
            <del key={word.id} className="text-bad">
              {word.text}{" "}
            </del>
          );
        }
        if (restored.has(word.id)) {
          return (
            <ins key={word.id} className="text-good">
              {word.text}{" "}
            </ins>
          );
        }
        return <span key={word.id}>{word.text} </span>;
      })}
    </p>
  );
}

/** "Cut 1", "Captions", "Scene 2". */
export function titlesOf({ groups }: Plan): Map<string, string> {
  const counts = { cut: 0, captions: 0, scene: 0 };
  return new Map(
    groups.map(({ id, kind }) => {
      counts[kind] += 1;
      const isOnly = groups.filter((group) => group.kind === kind).length === 1;
      const name = { cut: "Cut", captions: "Captions", scene: "Scene" }[kind];
      return [id, isOnly && kind === "captions" ? name : `${name} ${counts[kind]}`];
    }),
  );
}
