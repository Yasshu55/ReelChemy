"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  addImage,
  checkImage,
  describeImageFailure,
  needsNewPicture,
  prepareImage,
  removeImage,
} from "@/lib/asset-client";
import { IMAGE_TYPES, MAX_DESCRIPTION_LENGTH, MAX_IMAGES } from "@/lib/asset-rules";
import type { ProjectAsset } from "@/lib/project-client";
import { sessionClient } from "@/lib/session-client";
import { putWithProgress } from "@/lib/upload-client";
import { button, heading } from "./styles";
import type { Assets } from "./useAssets";

const STATES: Record<ProjectAsset["status"], string> = {
  uploading: "Not uploaded yet",
  processing: "Preparing…",
  ready: "Ready",
  failed: "",
};

export function Images({ projectId, images }: { projectId: string; images: Assets }) {
  const { assets, pictures, refresh } = images;
  const shown = assets.filter(({ isRemoved, origin }) => !isRemoved && origin === "upload");
  const [file, setFile] = useState<File | null>(null);
  const [description, setDescription] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const uploading = progress !== null;
  useEffect(() => () => controller.current?.abort(), []);

  const choose = (chosen: File | undefined) => {
    const error = chosen ? checkImage(chosen) : null;
    setProblem(error && describeImageFailure(error));
    setFile(error ? null : (chosen ?? null));
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (!file || uploading) return;
    const abort = new AbortController();
    controller.current = abort;
    setProblem(null);
    setProgress(0);
    const error = await addImage({ apiFetch: sessionClient().apiFetch, put: putWithProgress }, projectId, {
      file,
      description: description.trim(),
      signal: abort.signal,
      onProgress: setProgress,
    });
    if (abort.signal.aborted) return;
    setProgress(null);
    if (error) setProblem(describeImageFailure(error));
    else {
      setFile(null);
      setDescription("");
      if (input.current) input.current.value = "";
    }
    await refresh();
  };
  const act = async (action: typeof prepareImage, id: string) => {
    setProblem(null);
    const error = await action(sessionClient().apiFetch, projectId, id);
    if (error) setProblem(describeImageFailure(error));
    await refresh();
  };

  return (
    <section aria-label="Images" className="flex flex-col gap-3">
      <h2 className={heading}>Images</h2>
      <p className="text-sm text-neutral-300">
        Screenshots or photos that prove or show what you say. PNG or JPEG, up to 10 MB.
      </p>
      {shown.length > 0 && (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {shown.map((asset) => (
            <li key={asset.id} className="flex gap-3 rounded-lg border border-neutral-800 p-2">
              <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded bg-neutral-900">
                {pictures[asset.id] && (
                  // Already in memory, so there is nothing to optimize.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={pictures[asset.id]?.url} alt="" className="max-h-full max-w-full object-contain" />
                )}
              </div>
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1 text-sm">
                <p className="line-clamp-2 w-full break-words">{asset.description}</p>
                {asset.status === "failed" ? (
                  <p className="text-red-300">{describeImageFailure(asset.errorCode)}</p>
                ) : (
                  <p className="text-neutral-300">{STATES[asset.status]}</p>
                )}
                <div className="flex gap-3">
                  {(asset.status === "uploading" || asset.status === "failed") &&
                    !needsNewPicture(asset.errorCode) && (
                      <button type="button" className="underline" disabled={uploading} onClick={() => void act(prepareImage, asset.id)}>
                        Try again
                      </button>
                    )}
                  <button
                    type="button"
                    className="underline"
                    aria-label={`Remove ${asset.description}`}
                    onClick={() => void act(removeImage, asset.id)}
                  >
                    Remove
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {shown.length < MAX_IMAGES && (
        <form onSubmit={(event) => void add(event)} className="flex flex-col gap-2">
          <input
            ref={input}
            type="file"
            aria-label="Picture"
            accept={IMAGE_TYPES.join(",")}
            disabled={uploading}
            onChange={(event) => choose(event.target.files?.[0])}
            className="text-sm text-neutral-300 file:mr-3 file:rounded-lg file:border file:border-solid file:border-neutral-700 file:bg-transparent file:px-3 file:py-1.5 file:text-sm file:text-white"
          />
          <div className="flex gap-2">
            <input
              type="text"
              aria-label="What does the picture show?"
              placeholder="What does it show? For example: my unpaid invoices"
              maxLength={MAX_DESCRIPTION_LENGTH}
              value={description}
              disabled={uploading}
              onChange={(event) => setDescription(event.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-neutral-700 bg-transparent px-3 py-1.5 text-sm"
            />
            <button type="submit" className={button} disabled={!file || description.trim() === "" || uploading}>
              {uploading ? `${Math.round(progress * 100)}%` : "Add"}
            </button>
          </div>
        </form>
      )}
      {problem && (
        <p role="alert" className="text-sm text-red-300">
          {problem}
        </p>
      )}
    </section>
  );
}
