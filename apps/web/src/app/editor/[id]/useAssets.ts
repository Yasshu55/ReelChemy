"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { type LoadedPicture, loadPicture, loadSound } from "@/lib/asset-client";
import { playsFilms } from "@/lib/films";
import { type ProjectAsset, readProject } from "@/lib/project-client";
import { sessionClient } from "@/lib/session-client";

const POLL_MS = 1_500;

/**
 * The project's pictures and music, and those of them that are in memory.
 * Follows the ones that are still being prepared.
 */
export function useAssets(projectId: string, first: ProjectAsset[]) {
  const [assets, setAssets] = useState(first);
  const [pictures, setPictures] = useState<Record<string, LoadedPicture>>({});
  /** Addresses of the music, by ID. */
  const [sounds, setSounds] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const started = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    const result = await readProject(sessionClient().apiFetch, projectId);
    if (result.ok) setAssets(result.project.assets);
  }, [projectId]);

  const busy = assets.some(({ status }) => status === "processing");
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  // Each one is loaded once. A finished picture never changes.
  useEffect(() => {
    for (const asset of assets) {
      const { id, kind } = asset;
      if (asset.status !== "ready" || started.current.has(id)) continue;
      if (kind === "graphic" && !playsFilms()) continue;
      started.current.add(id);
      const signal = AbortSignal.timeout(30_000);
      const loading =
        kind === "music"
          ? loadSound(asset, signal).then((url) => setSounds((all) => ({ ...all, [id]: url })))
          : loadPicture(asset, signal).then((picture) => setPictures((all) => ({ ...all, [id]: picture })));
      loading.catch(() => setFailed((all) => new Set(all).add(id)));
    }
  }, [assets]);

  // The browser frees the pictures by itself when the page closes.
  const retry = useCallback(async () => {
    for (const id of failed) started.current.delete(id);
    setFailed(new Set());
    await refresh();
  }, [failed, refresh]);

  return { assets, pictures, sounds, failed, refresh, retry };
}
export type Assets = ReturnType<typeof useAssets>;
