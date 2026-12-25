import { previewOf, STYLES } from "@/styles";

/** The looks to choose from, each with a frame that the app drew itself. */
export function StylePicker({ name, value, removed, onChoose }: {
  /** Of the inputs. Unique on its page. */
  name: string;
  value: string;
  /** The name of the current style, if its folder is gone. */
  removed?: string | undefined;
  onChoose: (id: string) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-3">
        {STYLES.map((style) => (
          <label
            key={style.id}
            title={style.description}
            className="flex w-28 cursor-pointer flex-col gap-1.5 rounded-lg border border-edge p-1.5 text-sm hover:bg-raised has-checked:border-accent has-checked:bg-raised has-focus-visible:outline-2 has-focus-visible:outline-accent has-disabled:cursor-default"
          >
            <input type="radio" name={name} className="sr-only" aria-label={style.name} checked={value === style.id} onChange={() => onChoose(style.id)} />
            {/* A small local file, so there is nothing to optimize. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={previewOf(style.id)} alt="" width={360} height={640} loading="lazy" className="aspect-9/16 w-full rounded object-cover" />
            <span className="px-0.5 leading-tight">{style.name}</span>
          </label>
        ))}
      </div>
      <p className="text-sm text-muted">
        {removed !== undefined
          ? `This video keeps the style ${removed}, which can no longer be chosen.`
          : STYLES.find(({ id }) => id === value)?.description}
      </p>
    </div>
  );
}
