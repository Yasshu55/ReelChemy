import { useState } from "react";
import type { UserStyleView } from "@/lib/user-styles";
import { previewOf, STYLES } from "@/styles";

const NOTHING: readonly UserStyleView[] = [];

/** The looks to choose from: those of the app, each with a frame that it drew itself, and the user's own. */
export function StylePicker({ name, value, own = NOTHING, removed, onChoose, onRemove }: {
  /** Of the inputs. Unique on its page. */
  name: string;
  value: string;
  /** Made from reference videos of this user. */
  own?: readonly UserStyleView[];
  /** The name of the current style, if it is gone. */
  removed?: string | undefined;
  onChoose: (id: string) => void;
  /** Deletes a style of the user. False if that did not work. */
  onRemove?: (id: string) => Promise<boolean>;
}) {
  const [failed, setFailed] = useState(false);
  const ready = own.filter(({ status }) => status === "ready");
  const looks = [
    ...STYLES.map(({ id, name: title, description }) => ({ id, title, description, image: previewOf(id) })),
    ...ready.map(({ styleId, name: title, description, stillUrl }) => ({ id: styleId, title: title ?? "Your style", description: description ?? "", image: stillUrl })),
  ];
  const chosen = ready.find(({ styleId }) => styleId === value);
  const waiting = own.filter(({ status }) => status === "processing").length;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-3">
        {looks.map(({ id, title, description, image }) => (
          <label
            key={id}
            title={description}
            className="flex w-28 cursor-pointer flex-col gap-1.5 rounded-lg border border-edge p-1.5 text-sm hover:bg-raised has-checked:border-accent has-checked:bg-raised has-focus-visible:outline-2 has-focus-visible:outline-accent has-disabled:cursor-default"
          >
            <input type="radio" name={name} className="sr-only" aria-label={title} checked={value === id} onChange={() => onChoose(id)} />
            {/* A small file, so there is nothing to optimize. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {image ? <img src={image} alt="" width={360} height={640} loading="lazy" className="aspect-9/16 w-full rounded object-cover" /> : <span className="aspect-9/16 w-full rounded bg-raised" />}
            <span className="px-0.5 leading-tight">{title}</span>
          </label>
        ))}
      </div>
      <p className="text-sm text-muted">
        {removed !== undefined
          ? `This video keeps the style ${removed}, which can no longer be chosen.`
          : looks.find(({ id }) => id === value)?.description}
        {chosen && onRemove && (
          <>
            {" "}
            <button type="button" className="underline" aria-label={`Delete the style ${chosen.name}`} onClick={() => void onRemove(chosen.id).then((isGone) => setFailed(!isGone))}>
              Delete this style
            </button>
          </>
        )}
      </p>
      {waiting > 0 && <p className="text-sm text-muted">{waiting === 1 ? "A style is" : `${waiting} styles are`} being made from your reference video.</p>}
      {failed && <p role="alert" className="text-sm text-bad">That style could not be deleted. Please try again.</p>}
    </div>
  );
}
