"use client";

import {
  type CaptionPreset,
  type CaptionStyle,
  type EdlV1,
  formatOf,
  MAX_SILENCE_THRESHOLD_MS,
  MIN_SILENCE_THRESHOLD_MS,
  type VideoFormat,
} from "@reelchemy/edl";
import { StylePicker } from "@/components/StylePicker";
import { useOwnStyles } from "@/components/useOwnStyles";
import type { EditStore } from "@/lib/edit-store";
import { DEFAULT_STYLE, findStyle } from "@/styles";
import { heading, panel } from "./styles";
import { useDraft } from "./useDraft";

const PRESETS: [CaptionPreset, string][] = [
  ["signature", "Signature"],
  ["bold-pop", "Bold pop"],
  ["highlight-box", "Highlight box"],
  ["minimal-clean", "Minimal clean"],
];
const FORMAT_NAMES: [VideoFormat, string][] = [
  ["vertical", "Vertical 9:16"],
  ["horizontal", "Horizontal 16:9"],
];
/** Dragging gives many values. Saves one once it has rested this long. */
const SETTLE_MS = 400;

export function Controls({ edl, store }: { edl: EdlV1; store: EditStore }) {
  const style = edl.captionStyle;
  const change = (patch: Partial<CaptionStyle>) =>
    store.edit("Change caption style", { op: "update_caption_style", patch });
  const [preset, choosePreset] = useDraft(style.preset, (value) => change({ preset: value }));
  const [uppercase, chooseUppercase] = useDraft(style.uppercase, (value) =>
    change({ uppercase: value }),
  );
  const [format, chooseFormat] = useDraft(formatOf(edl.meta), (value) =>
    store.edit("Change format", { op: "set_format", format: value }),
  );
  const [look, chooseLook] = useDraft(edl.style?.id ?? DEFAULT_STYLE, (value) =>
    store.edit("Change style", { op: "set_style", styleId: value }),
  );
  const { styles: own } = useOwnStyles();
  const isKnown = findStyle(look) !== undefined || own.some(({ styleId, status }) => styleId === look && status === "ready");
  /** Then the user's place counts only where a clip or the speaker fills the picture. */
  const placesCaptions = edl.style?.layouts[formatOf(edl.meta)].speaker?.caption !== undefined;
  return (
    <section aria-label="Style and pauses" className={`${panel} flex flex-col gap-5`}>
      <fieldset className="flex flex-col gap-2">
        <legend className={`${heading} mb-2`}>Style</legend>
        <StylePicker name="style" value={look} own={own} removed={isKnown ? undefined : edl.style?.name} onChoose={chooseLook} />
      </fieldset>
      <Options legend="Format" name="format" options={FORMAT_NAMES} value={format} onChoose={chooseFormat} />
      <Options legend="Caption style" name="preset" options={PRESETS} value={preset} onChoose={choosePreset} />
      <div className="grid grid-cols-1 gap-x-8 gap-y-3 sm:grid-cols-2">
        <Setting
          label="Text color"
          type="color"
          value={style.textColor.toLowerCase()}
          onCommit={(textColor) => change({ textColor: textColor.toUpperCase() })}
        />
        <Setting
          label="Highlight color"
          type="color"
          value={style.highlightColor.toLowerCase()}
          onCommit={(highlightColor) => change({ highlightColor: highlightColor.toUpperCase() })}
        />
        <Setting
          label="Size"
          type="range"
          min={36}
          max={96}
          value={style.fontSize}
          onCommit={(value) => change({ fontSize: Number(value) })}
        />
        <Setting
          label="Position"
          name="Caption position"
          type="range"
          min={15}
          max={85}
          value={style.positionY}
          show={(value) => `${value}%`}
          onCommit={(value) => change({ positionY: Number(value) })}
        />
        <Setting
          label="Words at once"
          type="range"
          min={1}
          max={5}
          value={style.wordsPerLine}
          onCommit={(value) => change({ wordsPerLine: Number(value) })}
        />
        <label className="flex items-center justify-between gap-3 text-sm">
          Capital letters
          <input
            type="checkbox"
            className="size-4 accent-accent"
            checked={uppercase}
            onChange={(event) => chooseUppercase(event.target.checked)}
          />
        </label>
      </div>
      {placesCaptions && <p className="text-sm text-muted">This style has its own place for captions, so the position hardly changes them.</p>}
      <div className="flex flex-col gap-2">
        <h2 className={heading}>Pauses</h2>
        <Setting
          label="Cut pauses longer than"
          type="range"
          min={MIN_SILENCE_THRESHOLD_MS}
          max={MAX_SILENCE_THRESHOLD_MS}
          step={50}
          value={edl.silenceThresholdMs}
          show={(value) => `${(Number(value) / 1_000).toFixed(2)} s`}
          onCommit={(value) =>
            store.edit("Change pause length", {
              op: "set_silence_threshold",
              thresholdMs: Number(value),
            })
          }
        />
      </div>
    </section>
  );
}

function Options<T extends string>({ legend, name, options, value, onChoose }: {
  legend: string;
  name: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChoose: (value: T) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className={`${heading} mb-2`}>{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map(([option, label]) => (
          <label
            key={option}
            className="cursor-pointer rounded-lg border border-edge px-3 py-1.5 text-sm hover:bg-raised has-checked:border-accent has-checked:bg-raised has-focus-visible:outline-2 has-focus-visible:outline-accent"
          >
            <input type="radio" name={name} className="sr-only" checked={value === option} onChange={() => onChoose(option)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Shows a value while it is being changed, and the saved one otherwise. */
export function Setting({
  label,
  name = label,
  type,
  value,
  show = String,
  onCommit,
  ...range
}: {
  label: string;
  /** For screen readers, if the label alone is not clear. */
  name?: string;
  type: "color" | "range";
  value: string | number;
  show?: (value: string) => string;
  onCommit: (value: string) => Promise<void>;
  min?: number;
  max?: number;
  step?: number;
}) {
  const [current, choose] = useDraft(String(value), onCommit, SETTLE_MS);
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span className="shrink-0">{label}</span>
      <span className="flex min-w-0 items-center gap-2">
        <input
          type={type}
          aria-label={name}
          value={current}
          {...range}
          {...(type === "range" ? { "aria-valuetext": show(current) } : {})}
          onChange={(event) => choose(event.target.value)}
          className={type === "color" ? "h-8 w-12 cursor-pointer" : "min-w-0 accent-accent"}
        />
        {type === "range" && (
          <span className="w-14 text-right tabular-nums text-muted">{show(current)}</span>
        )}
      </span>
    </label>
  );
}
