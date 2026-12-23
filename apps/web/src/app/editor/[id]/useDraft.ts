"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Shows a choice at once while it is being saved, and the saved value
 * otherwise. With `settleMs`, only a value that rests that long is saved.
 */
export function useDraft<T extends string | boolean>(
  saved: T,
  commit: (value: T) => Promise<void>,
  settleMs = 0,
): [T, (value: T) => void] {
  const [draft, setDraft] = useState<T | null>(null);
  const latest = useRef(saved);
  const sending = useRef<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    latest.current = saved;
  }, [saved]);

  const send = async (value: T) => {
    // What the project will hold once everything sent so far is saved.
    if (value !== (sending.current ?? latest.current)) {
      sending.current = value;
      await commit(value);
      if (sending.current === value) sending.current = null;
    } else if (sending.current !== null) {
      return; // It is on its way, and clears the draft when it arrives.
    }
    // Saved or refused, the server's value is now the one to show.
    setDraft((now) => (now === value ? null : now));
  };
  const choose = (value: T) => {
    setDraft(value);
    clearTimeout(timer.current);
    if (settleMs === 0) void send(value);
    else timer.current = setTimeout(() => void send(value), settleMs);
  };
  return [draft ?? saved, choose];
}
