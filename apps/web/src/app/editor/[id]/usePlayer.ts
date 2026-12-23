import type { PlayerRef } from "@remotion/player";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/** The output frame on screen. Updates on every frame while playing. */
export function usePlayerFrame(player: PlayerRef | null): number {
  const subscribe = useCallback(
    (notify: () => void) => {
      player?.addEventListener("frameupdate", notify);
      return () => player?.removeEventListener("frameupdate", notify);
    },
    [player],
  );
  return useSyncExternalStore(
    subscribe,
    () => player?.getCurrentFrame() ?? 0,
    () => 0,
  );
}

export function usePlayerState(player: PlayerRef | null) {
  const [state, setState] = useState({
    playing: false,
    waiting: false,
    muted: false,
  });
  useEffect(() => {
    if (!player) return;
    const on = (changes: Partial<typeof state>) => () =>
      setState((before) => ({ ...before, ...changes }));
    const play = on({ playing: true });
    const stop = on({ playing: false, waiting: false });
    const wait = on({ waiting: true });
    const resume = on({ waiting: false });
    const mute = ({ detail }: { detail: { isMuted: boolean } }) =>
      on({ muted: detail.isMuted })();
    player.addEventListener("play", play);
    player.addEventListener("pause", stop);
    player.addEventListener("ended", stop);
    player.addEventListener("waiting", wait);
    player.addEventListener("resume", resume);
    player.addEventListener("mutechange", mute);
    return () => {
      player.removeEventListener("play", play);
      player.removeEventListener("pause", stop);
      player.removeEventListener("ended", stop);
      player.removeEventListener("waiting", wait);
      player.removeEventListener("resume", resume);
      player.removeEventListener("mutechange", mute);
    };
  }, [player]);
  return state;
}
