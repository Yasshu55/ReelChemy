"use client";

import { useRouter } from "next/navigation";
import { type ClipboardEvent, type DragEvent, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { IMAGE_TYPES, isImageType, MAX_DESCRIPTION_LENGTH, MAX_IMAGES } from "@/lib/asset-rules";
import { StylePicker } from "@/components/StylePicker";
import { useOwnStyles } from "@/components/useOwnStyles";
import { describeFailure } from "@/lib/ingest-client";
import { MAX_PROMPT_LENGTH, MAX_TAG_LENGTH } from "@/lib/limits";
import type { ModelChoice } from "@/lib/llm";
import { sessionClient } from "@/lib/session-client";
import type { SpeechChoice } from "@/lib/speech";
import { checkPicture, createStart, describeReferenceFailure, type StartChoice, type StartPicture } from "@/lib/start-client";
import { checkFile, putWithProgress, readVideoDuration, type UploadError } from "@/lib/upload-client";
import { ACCEPTED_FILES } from "@/lib/upload-rules";
import { DEFAULT_STYLE } from "@/styles";

const MESSAGES: Record<UploadError, string> = {
  cancelled: "Upload cancelled.",
  empty: "That file is empty.",
  failed: "The upload did not finish. Check your connection and try again.",
  rate_limited: "Too many uploads. Please wait ten minutes and try again.",
  signed_out: "Your session ended. Please sign in again.",
  too_large: "That file is over 500 MB.",
  too_long: "That video is over 5 minutes.",
  unsupported_type: "Please choose an MP4, MOV or WebM file.",
};

type State =
  | { step: "idle" }
  | { step: "uploading"; name: string; fraction: number }
  | { step: "failed"; error: UploadError }
  | { step: "done"; name: string; problem: string | null; lostFiles: string[] };

const FIRST_CHOICE: Omit<StartChoice, "wish" | "model"> = { mode: "full", pace: "gentle", format: "auto", style: DEFAULT_STYLE, footage: true };
const quiet = "rounded-lg border border-edge px-3 py-1.5 text-sm hover:bg-raised disabled:opacity-50";

/** One box for everything: the video, pictures, a wish and a few choices. */
export function StartBox({ models, speech }: { models: ModelChoice[]; speech: SpeechChoice[] }) {
  const router = useRouter();
  const [state, setState] = useState<State>({ step: "idle" });
  const [video, setVideo] = useState<File | null>(null);
  const [pictures, setPictures] = useState<(StartPicture & { url: string })[]>([]);
  const [wish, setWish] = useState("");
  const first = models[0]?.id;
  const [choice, setChoice] = useState<Omit<StartChoice, "wish">>({ ...FIRST_CHOICE, ...(first ? { model: first } : {}) });
  const [reference, setReference] = useState<{ file: File; isAllowed: boolean } | null>(null);
  const { styles, remove, again: readStyles } = useOwnStyles();
  const [problem, setProblem] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const controller = useRef<AbortController | null>(null);
  /** The same start again, unless something in the box was changed. */
  const again = useRef<ReturnType<typeof createStart> | null>(null);
  const videoInput = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const busy = state.step === "uploading";
  const isFull = choice.mode === "full";
  /** For the user to confirm the right to use the reference video. */
  const isWaiting = reference !== null && !reference.isAllowed;

  useEffect(() => {
    // A file chosen before this code had loaded is still waiting in the input.
    take(Array.from(videoInput.current?.files ?? []));
    mounted.current = true;
    return () => {
      mounted.current = false;
      // In development React removes and restores this component once, right
      // after it loads. Only a real removal may cancel an upload.
      setTimeout(() => {
        if (!mounted.current) controller.current?.abort();
      });
    };
  }, []);

  // Leaving the page stops the upload, so let the browser ask first.
  useEffect(() => {
    if (!busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  function changed() {
    again.current = null;
    setProblem(null);
    setState((old) => (old.step === "uploading" ? old : { step: "idle" }));
  }

  /** Sorts what was dropped, pasted or chosen into the video and the pictures. */
  function take(files: File[]) {
    if (files.length === 0) return;
    changed();
    const isPicture = ({ type }: File) => isImageType(type);
    const film = files.find((file) => !isPicture(file));
    if (film) setVideo(film);
    const found = files.filter(isPicture);
    const refused = found.map(checkPicture).filter((one) => one !== null);
    const good = found.filter((file) => checkPicture(file) === null);
    setPictures((old) => {
      const room = Math.max(0, MAX_IMAGES - old.length);
      return [...old, ...good.slice(0, room).map((file) => ({ id: crypto.randomUUID(), file, note: "", url: URL.createObjectURL(file) }))];
    });
    if (refused.length > 0) setProblem(refused.join(" "));
    else if (good.length > MAX_IMAGES - pictures.length) setProblem(`A video can have ${MAX_IMAGES} pictures.`);
  }

  async function takeReference([file]: File[]) {
    if (!file) return;
    changed();
    setReference({ file, isAllowed: false });
    const wrong = await checkFile(file, readVideoDuration);
    if (!wrong) return;
    setReference(null);
    setProblem(`${file.name}: ${describeReferenceFailure(wrong)}`);
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    if (!video || busy || isWaiting) return;
    const { name } = video;
    again.current ??= createStart(
      { video, pictures, reference: reference?.isAllowed ? reference.file : null, choice: { ...choice, wish } },
      { apiFetch: sessionClient().apiFetch, put: putWithProgress, readDuration: readVideoDuration },
    );
    const abort = new AbortController();
    controller.current = abort;
    setProblem(null);
    setState({ step: "uploading", name, fraction: 0 });
    const result = await again.current(abort.signal, (fraction) => setState({ step: "uploading", name, fraction }));
    if (!result.ok) return setState({ step: "failed", error: result.error });
    again.current = null;
    pictures.forEach(({ url }) => URL.revokeObjectURL(url));
    setVideo(null);
    setPictures([]);
    setWish("");
    setReference(null);
    readStyles();
    setState({ step: "done", name, problem: result.processing, lostFiles: result.lostFiles });
    router.push(`/dashboard?project=${result.projectId}`, { scroll: false });
    router.refresh();
  }

  const percent = busy ? Math.round(state.fraction * 100) : 0;
  const set = (change: Partial<Omit<StartChoice, "wish">>) => {
    changed();
    setChoice((old) => ({ ...old, ...change }));
  };
  return (
    <form
      aria-label="Upload a video"
      role="region"
      onSubmit={(event) => void start(event)}
      onPaste={(event: ClipboardEvent) => {
        const files = Array.from(event.clipboardData.files);
        if (files.length === 0 || busy) return;
        event.preventDefault();
        take(files);
      }}
      onDragOver={(event: DragEvent) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event: DragEvent) => {
        event.preventDefault();
        setDragging(false);
        if (!busy) take(Array.from(event.dataTransfer.files));
      }}
      className={`flex flex-col gap-4 rounded-2xl border bg-surface p-5 shadow-sm ${dragging ? "border-accent" : "border-edge"}`}
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
        <legend className="sr-only">New video</legend>
        {(video || pictures.length > 0) && (
          <ul aria-label="Files" className="grid gap-3 sm:grid-cols-2">
            {video && (
              <li className="flex items-center gap-3 rounded-lg border border-edge p-2 sm:col-span-2">
                <span aria-hidden className="flex size-14 shrink-0 items-center justify-center rounded bg-raised">
                  <svg viewBox="0 0 24 24" className="size-6 fill-current">
                    <path d="M7 4.5v15l12.5-7.5z" />
                  </svg>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{video.name}</span>
                  <span className="text-sm text-muted">{Math.max(0.1, video.size / 1_048_576).toFixed(1)} MB</span>
                </span>
                <button
                  type="button"
                  className="px-2 text-sm underline"
                  aria-label={`Remove ${video.name}`}
                  onClick={() => {
                    changed();
                    setVideo(null);
                  }}
                >
                  Remove
                </button>
              </li>
            )}
            {pictures.map(({ id, file, note, url }) => (
              <li key={id} className={`flex gap-3 rounded-lg border border-edge p-2 ${isFull ? "" : "opacity-50"}`}>
                {/* Already in memory, so there is nothing to optimize. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={url} alt="" className="size-14 shrink-0 rounded bg-raised object-cover" />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <input
                    aria-label={`What ${file.name} shows`}
                    placeholder="What does it show?"
                    value={note}
                    maxLength={MAX_DESCRIPTION_LENGTH}
                    onChange={({ target }) => {
                      changed();
                      setPictures((old) => old.map((one) => (one.id === id ? { ...one, note: target.value } : one)));
                    }}
                    className="w-full rounded border border-edge bg-page px-2 py-1 text-sm"
                  />
                  <button
                    type="button"
                    className="self-start text-sm underline"
                    aria-label={`Remove ${file.name}`}
                    onClick={() => {
                      changed();
                      URL.revokeObjectURL(url);
                      setPictures((old) => old.filter((one) => one.id !== id));
                    }}
                  >
                    Remove
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}

        <textarea
          aria-label="What you want"
          rows={2}
          maxLength={MAX_PROMPT_LENGTH}
          disabled={!isFull}
          value={wish}
          onChange={({ target }) => {
            changed();
            setWish(target.value);
          }}
          placeholder={isFull ? "Anything special? For example: show the before and after pictures when I name the numbers. (optional)" : "Captions only: your words, shorter pauses, nothing else."}
          className="w-full resize-y bg-transparent text-base placeholder:text-muted focus:outline-none"
        />

        <div className="flex flex-wrap items-center gap-2">
          <FileButton label={video ? "Another video" : "Choose a video"} isMain={!video}>
            <input ref={videoInput} type="file" accept={ACCEPTED_FILES} className="sr-only" onChange={({ target }) => takeInput(target, take)} />
          </FileButton>
          <FileButton label="Add pictures">
            <input type="file" multiple accept={IMAGE_TYPES.join(",")} className="sr-only" onChange={({ target }) => takeInput(target, take)} />
          </FileButton>
          <span className="text-sm text-muted">
            {video ? "Pictures can prove what you say, for example screenshots." : "Or drop files here. MP4, MOV or WebM, up to 5 minutes and 500 MB."}
          </span>
        </div>

        <fieldset className="flex min-w-0 flex-col gap-2 border-t border-line pt-4">
          <legend className="sr-only">Style</legend>
          <span aria-hidden className="text-sm text-muted">Style</span>
          <StylePicker
            name="new-style"
            value={choice.style}
            own={styles}
            onChoose={(style) => set({ style })}
            onRemove={async (id) => {
              const isGone = await remove(id);
              if (isGone) set({ style: DEFAULT_STYLE });
              return isGone;
            }}
          />
          {reference ? (
            <div role="group" aria-label="Reference video" className="flex flex-col gap-2 rounded-lg border border-edge p-3 text-sm">
              <span className="flex items-center gap-3">
                <span className="min-w-0 flex-1 truncate font-medium">{reference.file.name}</span>
                <button type="button" className="underline" aria-label={`Remove ${reference.file.name}`} onClick={() => {
                  changed();
                  setReference(null);
                }}>
                  Remove
                </button>
              </span>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={reference.isAllowed}
                  onChange={({ target }) => {
                    changed();
                    setReference({ ...reference, isAllowed: target.checked });
                  }}
                  className="mt-0.5 size-4 accent-accent"
                />
                I have the right to use this video as a reference.
              </label>
              <p className="text-muted">
                The AI learns a style from it and keeps the style and a few stills for you. The video itself is never shown and is deleted after 7 days. Its speech is transcribed and its pictures go to the AI model, which costs extra. If it does not work, your video gets the style chosen above.
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <FileButton label="Add a reference video">
                <input type="file" accept={ACCEPTED_FILES} className="sr-only" onChange={({ target }) => takeInput(target, (files) => void takeReference(files))} />
              </FileButton>
              <span className="text-sm text-muted">A video whose look you want. It becomes a style of your own.</span>
            </div>
          )}
        </fieldset>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 border-t border-line pt-4 text-sm">
          <Choice label="Edit" value={choice.mode} onChange={(mode) => set({ mode })} options={{ full: "Full edit", captions: "Captions only" }} />
          {isFull && models.length > 1 && (
            <Choice label="AI model" value={choice.model ?? ""} onChange={(model) => set({ model })} options={Object.fromEntries(models.map(({ id, name }) => [id, name]))} />
          )}
          {speech.length > 1 && (
            <Choice label="Speech to text" value={choice.speech ?? speech[0]!.id} onChange={(id) => set({ speech: id })} options={Object.fromEntries(speech.map(({ id, name }) => [id, name]))} />
          )}
          <Choice label="Format" value={choice.format} onChange={(format) => set({ format })} options={{ auto: "Like the upload", vertical: "Vertical 9:16", horizontal: "Horizontal 16:9" }} />
          <Choice label="Pauses" value={choice.pace} onChange={(pace) => set({ pace })} options={{ gentle: "Natural", tight: "Short" }} />
          {isFull && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={choice.footage} onChange={({ target }) => set({ footage: target.checked })} className="size-4 accent-accent" />
              Add stock clips
            </label>
          )}
          <label className="flex items-center gap-2">
            <span className="text-muted">Tag</span>
            <input
              value={choice.tag ?? ""}
              maxLength={MAX_TAG_LENGTH}
              placeholder="optional"
              title="Videos with the same tag stand side by side on the page Costs and times"
              onChange={({ target }) => set({ tag: target.value })}
              className="w-32 rounded-lg border border-edge bg-page px-2 py-1.5"
            />
          </label>
          <button
            type="submit"
            disabled={!video || busy || isWaiting}
            className="ml-auto rounded-full bg-accent px-5 py-2 font-medium text-on-accent hover:bg-accent-strong disabled:opacity-40"
          >
            {state.step === "failed" ? "Try again" : "Create video"}
          </button>
        </div>
        {isFull && models.length === 0 && (
          <p className="text-sm text-muted">Only captions are possible until an AI model is set up.</p>
        )}
        {isFull && models.length > 0 && pictures.length > 0 && (
          <p className="text-sm text-muted">The AI model looks at your pictures to find what to point at.</p>
        )}
      </fieldset>

      {busy && (
        <div className="flex items-center gap-4">
          <p className="max-w-[40%] truncate text-sm">Uploading {state.name}</p>
          <progress aria-label="Upload progress" max={100} value={percent} className="min-w-0 flex-1 accent-accent" />
          <p className="text-sm text-muted tabular-nums">{percent}%</p>
          <button type="button" onClick={() => controller.current?.abort()} className={quiet}>
            Cancel
          </button>
        </div>
      )}
      {(problem ?? state.step === "failed") && (
        <p role="alert" className="text-sm text-bad">
          {problem ?? (state.step === "failed" && MESSAGES[state.error])}
        </p>
      )}
      {state.step === "done" && (
        <div role="status" className="flex flex-col gap-1 text-sm text-good">
          <p>
            Uploaded {state.name}.{" "}
            {state.problem === null ? "Processing has started." : `${describeFailure(state.problem).message} Try again below.`}
          </p>
          {state.lostFiles.map((line) => (
            <p key={line} className="text-warn">
              Not added: {line}
            </p>
          ))}
        </div>
      )}
    </form>
  );
}

/** Lets the same file be chosen again. */
function takeInput(input: HTMLInputElement, take: (files: File[]) => void) {
  const files = Array.from(input.files ?? []);
  input.value = "";
  take(files);
}

function FileButton({ label, isMain = false, children }: { label: string; isMain?: boolean; children: ReactNode }) {
  return (
    <label
      className={`cursor-pointer rounded-lg px-3 py-1.5 text-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent ${
        isMain ? "bg-accent font-medium text-on-accent hover:bg-accent-strong" : "border border-edge hover:bg-raised"
      }`}
    >
      {label}
      {children}
    </label>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: Record<T, string>;
  onChange: (value: T) => void;
}) {
  return (
    <label className="flex items-center gap-2">
      <span className="text-muted">{label}</span>
      <select
        value={value}
        onChange={({ target }) => onChange(target.value as T)}
        className="rounded-lg border border-edge bg-page px-2 py-1.5"
      >
        {(Object.entries(options) as [T, string][]).map(([key, text]) => (
          <option key={key} value={key}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}
