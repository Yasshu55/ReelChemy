"use client";

import { DEFAULT_MUSIC, type EdlV1 } from "@reelchemy/edl";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { addMusic, checkMusic, describeMusicFailure, needsNewMusic, prepareImage, removeImage } from "@/lib/asset-client";
import { MUSIC_FILES } from "@/lib/asset-rules";
import type { EditStore } from "@/lib/edit-store";
import { sessionClient } from "@/lib/session-client";
import { putWithProgress } from "@/lib/upload-client";
import { Setting } from "./Controls";
import { button, heading, panel } from "./styles";
import type { Assets } from "./useAssets";

const percent = (share: number) => Math.round(share * 100);

/** One piece of music that the user brings, under the speech of the video. */
export function Music({ projectId, edl, store, images }: { projectId: string; edl: EdlV1; store: EditStore; images: Assets }) {
  const { assets, refresh } = images;
  const uploaded = assets.find(({ kind, isRemoved }) => kind === "music" && !isRemoved);
  const { music } = edl;
  // After an undo this can be one that was removed from the list.
  const playing = music && assets.find(({ id }) => id === music.assetId);
  const [file, setFile] = useState<File | null>(null);
  const [mayUse, setMayUse] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const uploading = progress !== null;
  useEffect(() => () => controller.current?.abort(), []);

  const choose = (chosen: File | undefined) => {
    const error = chosen ? checkMusic(chosen) : null;
    setProblem(error && describeMusicFailure(error));
    setFile(error ? null : (chosen ?? null));
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || !mayUse || uploading) return;
    const abort = new AbortController();
    controller.current = abort;
    setProblem(null);
    setProgress(0);
    const error = await addMusic({ apiFetch: sessionClient().apiFetch, put: putWithProgress }, projectId, {
      file,
      rightsConfirmed: mayUse,
      signal: abort.signal,
      onProgress: setProgress,
    });
    if (abort.signal.aborted) return;
    setProgress(null);
    if (error) setProblem(describeMusicFailure(error));
    else {
      setFile(null);
      // Each file needs its own yes.
      setMayUse(false);
    }
    await refresh();
  };
  const act = async (action: typeof prepareImage, id: string) => {
    setProblem(null);
    const error = await action(sessionClient().apiFetch, projectId, id);
    if (error) setProblem(describeMusicFailure(error));
    await refresh();
  };
  const set = (label: string, next: EdlV1["music"] | null) => store.edit(label, { op: "set_music", music: next ?? null });
  const change = (label: string, patch: { volume?: number; duck?: number }) => store.edit(label, { op: "update_music", patch });

  return (
    <section aria-label="Music" className={`${panel} flex flex-col gap-3`}>
      <h2 className={heading}>Music</h2>
      {music && (
        <>
          <p className="text-sm break-words">In the video: {playing?.description ?? "a piece that is gone"}</p>
          <Setting
            label="Volume"
            name="Music volume"
            type="range"
            min={5}
            max={100}
            step={5}
            value={percent(music.volume)}
            show={(value) => `${value}%`}
            onCommit={(value) => change("Change music volume", { volume: Number(value) / 100 })}
          />
          <Setting
            label="Quieter while you speak"
            type="range"
            min={0}
            max={100}
            step={5}
            value={percent(music.duck)}
            show={(value) => `${value}%`}
            onCommit={(value) => change("Change music under speech", { duck: Number(value) / 100 })}
          />
          <button type="button" className={`${button} self-start`} onClick={() => void set("Take music out", null)}>
            Take music out
          </button>
        </>
      )}
      {uploaded && uploaded.id !== music?.assetId && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <p className="min-w-0 break-words">{uploaded.description}</p>
          {uploaded.status === "ready" && (
            <button type="button" className={button} onClick={() => void set("Add music", { ...DEFAULT_MUSIC, assetId: uploaded.id })}>
              Use in the video
            </button>
          )}
          {uploaded.status === "processing" && <p role="status" className="text-muted">Preparing…</p>}
          {uploaded.status === "failed" && <p className="text-bad">{describeMusicFailure(uploaded.errorCode)}</p>}
          {uploaded.status === "uploading" && <p className="text-muted">Not uploaded yet</p>}
          {(uploaded.status === "uploading" || uploaded.status === "failed") && !needsNewMusic(uploaded.errorCode) && (
            <button type="button" className="underline" disabled={uploading} onClick={() => void act(prepareImage, uploaded.id)}>
              Try again
            </button>
          )}
          <button type="button" className="underline" aria-label={`Remove ${uploaded.description}`} disabled={uploading} onClick={() => void act(removeImage, uploaded.id)}>
            Remove
          </button>
        </div>
      )}
      {!uploaded && (
        <form onSubmit={(event) => void add(event)} className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            One piece of your own, as MP3, M4A or WAV, up to 50 MB. It repeats until the video ends, and is quieter while somebody speaks.
          </p>
          <input
            type="file"
            aria-label="Music file"
            accept={MUSIC_FILES}
            disabled={uploading}
            onChange={(event) => choose(event.target.files?.[0])}
            className="text-sm text-muted file:mr-3 file:rounded-lg file:border file:border-solid file:border-edge file:bg-transparent file:px-3 file:py-1.5 file:text-sm file:text-ink"
          />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4 accent-accent" checked={mayUse} disabled={uploading} onChange={(event) => setMayUse(event.target.checked)} />
            I made this music or have the right to use it in this video.
          </label>
          <button type="submit" className={`${button} self-start`} disabled={!file || !mayUse || uploading}>
            {uploading ? `${Math.round(progress * 100)}%` : "Add music"}
          </button>
        </form>
      )}
      {problem && (
        <p role="alert" className="text-sm text-bad">
          {problem}
        </p>
      )}
    </section>
  );
}
