"use client";

import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { AiReply, EditorSnapshot, EditStore } from "@/lib/edit-store";
import { MAX_PROMPT_LENGTH } from "@/lib/limits";
import { DEFAULT_STYLE } from "@/styles";
import { Rules } from "./Rules";
import { button, heading, panel } from "./styles";

interface Exchange {
  id: number;
  prompt: string;
  /** Null while the AI works. */
  reply: AiReply | null;
}

export function Chat({ snapshot, store }: { snapshot: EditorSnapshot; store: EditStore }) {
  const { saved, pending, asking } = snapshot;
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [text, setText] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const prompt = text.trim();

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [exchanges]);

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    if (asking || prompt === "") return;
    const id = exchanges.length;
    setExchanges((all) => [...all, { id, prompt, reply: null }]);
    const reply = await store.ask(prompt);
    setExchanges((all) => all.map((one) => (one.id === id ? { ...one, reply } : one)));
    // After a problem the text stays, so it can be changed and sent again.
    if (reply.ok) setText("");
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // While typing Hindi, Enter can also pick a suggested word.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!event.repeat) void send();
  };

  return (
    <section aria-label="AI edits" className={`${panel} flex flex-col gap-3`}>
      <h2 className={heading}>Ask AI for an edit</h2>
      <div
        ref={log}
        role="log"
        aria-label="AI replies"
        className="flex max-h-72 flex-col gap-4 overflow-y-auto text-sm empty:hidden"
      >
        {exchanges.map(({ id, prompt, reply }) => (
          <div key={id} className="flex flex-col items-start gap-2">
            <p className="max-w-[85%] self-end rounded-lg bg-raised px-3 py-2 break-words whitespace-pre-wrap">
              {prompt}
            </p>
            {reply === null ? (
              <p className="text-muted">Working on it…</p>
            ) : reply.ok ? (
              <p className="break-words">{reply.summary}</p>
            ) : (
              <p className="break-words text-bad">{reply.message}</p>
            )}
            {reply?.ok && reply.versionId === saved.current.versionId && saved.canUndo && (
              <button
                type="button"
                className={button}
                disabled={pending > 0}
                onClick={() => void store.undo()}
              >
                Undo this edit
              </button>
            )}
          </div>
        ))}
      </div>
      <form onSubmit={(event) => void send(event)} className="flex flex-col gap-2">
        <textarea
          aria-label="What should change?"
          placeholder="Make the graphic about the price bigger, or: always use yellow captions"
          rows={2}
          maxLength={MAX_PROMPT_LENGTH}
          readOnly={asking}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={onKeyDown}
          className="resize-y rounded-lg border border-edge bg-transparent px-3 py-2 text-sm read-only:opacity-60"
        />
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted">
            {text.length}/{MAX_PROMPT_LENGTH}
          </span>
          <button type="submit" className={button} disabled={asking || prompt === ""}>
            Send
          </button>
        </div>
      </form>
      <Rules styleId={saved.current.edl.style?.id ?? DEFAULT_STYLE} answers={exchanges.filter(({ reply }) => reply !== null).length} />
    </section>
  );
}
