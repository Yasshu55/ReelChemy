// Reads whom to name for a file of Wikimedia Commons (SPEC.md §6.8).
import { z } from "zod";

const text = z.object({ value: z.coerce.string() }).optional().catch(undefined);
export const ExtMetadataSchema = z.object({
  LicenseShortName: text,
  Artist: text,
  Attribution: text,
});
export type ExtMetadata = z.infer<typeof ExtMetadataSchema>;
/** For the parameter that leaves the other fields out. */
export const EXT_FIELDS = Object.keys(ExtMetadataSchema.shape).join("|");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", ndash: "–", mdash: "—" };
/** The author field is a piece of a web page that anybody can edit. */
export function plain(html: string, limit: number): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (whole, decimal?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES[name.toLowerCase()] ?? whole;
      const code = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\s]+/gu, " ")
    .trim()
    .slice(0, limit)
    .trim();
}

/** Whom to name for a file. The licence is only noted. It never keeps a file out. */
export function creditFor(metadata: ExtMetadata | undefined): string {
  const read = (field: keyof ExtMetadata, limit: number) => plain(metadata?.[field]?.value ?? "", limit);
  // Some authors say how they want to be named.
  const author = read("Attribution", 120) || read("Artist", 80) || "Unknown author";
  return [author, read("LicenseShortName", 60), "via Wikimedia Commons"].filter(Boolean).join(", ");
}
