"use client";

import { useEffect } from "react";
import type { EditorSnapshot, EditStore } from "@/lib/edit-store";
import { button, panel } from "./styles";

/** Controls that have their own undo, or their own use for these keys. */
const TYPING = 'input:not([type="range"], [type="radio"], [type="checkbox"]), textarea';

export function History({
  snapshot: { saved, pending, asking, problem },
  store,
}: {
  snapshot: EditorSnapshot;
  store: EditStore;
}) {
  const { canUndo, canRedo } = saved;
  const busy = pending > 0;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.repeat) return;
      if (event.target instanceof Element && event.target.matches(TYPING)) return;
      const key = event.key.toLowerCase();
      const redo = key === "y" || (key === "z" && event.shiftKey);
      if (key !== "z" && !redo) return;
      event.preventDefault();
      if (busy) return;
      if (redo && canRedo) void store.redo();
      if (!redo && canUndo) void store.undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store, busy, canUndo, canRedo]);

  // Leaving now could lose a change, so let the browser ask first.
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  return (
    <section aria-label="History" className={`${panel} flex flex-col gap-3`}>
      <div className="flex items-center gap-3">
        <button
          type="button"
          className={button}
          disabled={busy || !canUndo}
          onClick={() => void store.undo()}
        >
          Undo
        </button>
        <button
          type="button"
          className={button}
          disabled={busy || !canRedo}
          onClick={() => void store.redo()}
        >
          Redo
        </button>
        <span role="status" className="text-sm text-muted">
          {asking ? "AI is editing…" : busy ? "Saving…" : `Version ${saved.current.versionNumber} saved`}
        </span>
      </div>
      {problem && (
        <p role="alert" className="flex items-center gap-3 text-sm text-bad">
          {problem}
          <button type="button" className="underline" onClick={store.dismiss}>
            Dismiss
          </button>
        </p>
      )}
    </section>
  );
}
