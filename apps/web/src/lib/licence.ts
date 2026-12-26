// Decides whether a file of Wikimedia Commons may be in a video, and whom to
// name (SPEC.md §6.8). Anything unclear is a no.
import { z } from "zod";

const text = z.object({ value: z.coerce.string() }).optional().catch(undefined);
export const ExtMetadataSchema = z.object({
  LicenseShortName: text,
  License: text,
  LicenseUrl: text,
  UsageTerms: text,
  NonFree: text,
  Artist: text,
  Attribution: text,
});
export type ExtMetadata = z.infer<typeof ExtMetadataSchema>;
/** For the parameter that leaves the other fields out. */
export const EXT_FIELDS = Object.keys(ExtMetadataSchema.shape).join("|");

/** Whole names only, so "CC BY-SA 4.0" or "CC BY 4.0 or GFDL" is none of them. */
const PUBLIC_DOMAIN = /^(public domain|pd|cc0( 1\.0)?|cc[ -]pd[ -]mark( 1\.0)?)$/i;
/** With a country, as in "CC BY 3.0 us". */
const ATTRIBUTION = /^cc[ -]by[ -]\d\.\d([ -](igo|[a-z]{2}|scotland))?$/i;
/** The short code of the same licence, such as "cc-by-3.0-us" or "pd-old". */
const FREE_CODE = /^(pd\b[\w-]*|cc0|cc-zero|cc-by-\d\.\d(-[a-z]+)?)$/i;
/** Share alike, not commercial or no changes, in any of the fields. */
const CONDITION = /\b(by|cc)[ -](sa|nc|nd)\b|share[ -]?alike|non[ -]?commercial|no[ -]?deriv|gfdl|gnu free/i;
const FREE_ADDRESS = /^(https?:)?\/\/(www\.)?creativecommons\.org\/(licenses\/by\/|publicdomain\/)/i;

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

/** The author and the licence, or null if the file must not be used. */
export function creditFor(metadata: ExtMetadata | undefined): string | null {
  const read = (field: keyof ExtMetadata, limit = 200) => plain(metadata?.[field]?.value ?? "", limit);
  const [name, code, terms, address] = [read("LicenseShortName"), read("License"), read("UsageTerms", 1_000), read("LicenseUrl")];
  const isOwned = ATTRIBUTION.test(name);
  if (!isOwned && !PUBLIC_DOMAIN.test(name)) return null;
  if (code !== "" && !FREE_CODE.test(code)) return null;
  if (CONDITION.test(`${code} ${terms} ${address}`)) return null;
  if (isOwned && address !== "" && !FREE_ADDRESS.test(address)) return null;
  if (/^(true|1|yes)$/i.test(read("NonFree"))) return null;
  // Some authors say how they want to be named.
  const author = read("Attribution", 120) || read("Artist", 80);
  // CC BY asks for a name, so without one the condition cannot be met.
  if (isOwned && author === "") return null;
  return `${author || "Unknown author"}, ${name}, via Wikimedia Commons`;
}
