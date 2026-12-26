"use client";

import { useCallback, useEffect, useState } from "react";
import { sessionClient } from "@/lib/session-client";
import type { UserStyleView } from "@/lib/user-styles";

/** A style that is being made is asked for this often. */
const POLL_MS = 10_000;

/** The private styles of the user. Without the list everything else still works. */
export function useOwnStyles(): { styles: UserStyleView[]; remove: (id: string) => Promise<boolean>; again: () => void } {
  const [styles, setStyles] = useState<UserStyleView[]>([]);
  const [turn, setTurn] = useState(0);
  const again = useCallback(() => setTurn((old) => old + 1), []);
  useEffect(() => {
    let isOpen = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const response = await sessionClient().apiFetch("/api/user-styles");
      if (!response.ok || !isOpen) return;
      const found = ((await response.json()) as { styles: UserStyleView[] }).styles;
      if (!isOpen) return;
      setStyles(found);
      if (found.some(({ status }) => status === "processing")) timer = setTimeout(again, POLL_MS);
    };
    read().catch(() => undefined);
    return () => {
      isOpen = false;
      clearTimeout(timer);
    };
  }, [turn, again]);

  const remove = async (id: string) => {
    const response = await sessionClient().apiFetch(`/api/user-styles/${id}`, { method: "DELETE" }).catch(() => null);
    const isGone = response !== null && (response.ok || response.status === 404);
    if (isGone) setStyles((all) => all.filter((one) => one.id !== id));
    return isGone;
  };
  return { styles, remove, again };
}
