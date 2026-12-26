// Compares automatic edits: what each cost, how long it took and what is in the
// video (SPEC.md §7.11). Prints a table for each tag and writes a CSV file.
//   pnpm runs:report
//   pnpm runs:report --tag invoices --csv invoices.csv --limit 20
// Reads the database of DATABASE_URL in .env.local, and changes nothing in it.
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createDb, type Db } from "../apps/web/src/db/client.ts";
import { listRunReports } from "../apps/web/src/db/run-reports.ts";
import { byTag, toCsv, toTable } from "../apps/web/src/lib/run-report.ts";

const MAX_RUNS = 200;
/** More columns do not fit into a terminal. */
const SIDE_BY_SIDE = 4;

export function readOptions(args: string[]) {
  const { values } = parseArgs({ args, options: { tag: { type: "string" }, csv: { type: "string", default: "runs-report.csv" }, limit: { type: "string", default: "50" } } });
  const limit = Number(values.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RUNS) throw new Error(`--limit must be a whole number from 1 to ${MAX_RUNS}`);
  if (!values.csv.endsWith(".csv")) throw new Error("--csv must name a .csv file");
  return { tag: values.tag, csv: path.resolve(values.csv), limit };
}

/** @returns what to print */
export async function report(db: Db, { tag, csv, limit }: ReturnType<typeof readOptions>): Promise<string> {
  const reports = await listRunReports(db, { owner: "everyone", tag, limit });
  if (reports.length === 0) return tag === undefined ? "There are no automatic edits yet." : "No automatic edit has this tag.";
  const groups = byTag(reports);
  // The mark at the start tells Excel that this is UTF-8.
  await writeFile(csv, `\uFEFF${toCsv(groups.flatMap((group) => group.reports))}`);
  const tables = groups.flatMap((group) => {
    const parts = Array.from({ length: Math.ceil(group.reports.length / SIDE_BY_SIDE) }, (_, index) => group.reports.slice(index * SIDE_BY_SIDE, (index + 1) * SIDE_BY_SIDE));
    return parts.map((part) => `== ${group.tag ?? "Without a tag"} ==\n${toTable(part)}`);
  });
  return `${tables.join("\n\n\n")}\n\nWritten: ${csv}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const envFile = path.resolve(import.meta.dirname, "../.env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  try {
    const options = readOptions(process.argv.slice(2));
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL: missing");
    console.log(await report(createDb(process.env.DATABASE_URL), options));
  } catch (error) {
    // An error of the database can repeat its address, so only our own are shown.
    const isOurs = error instanceof Error && /^(--|DATABASE_URL: missing|Unknown option|Option)/.test(error.message);
    console.error(isOurs ? error.message : `The report did not work: ${error instanceof Error ? error.name : "unknown"}. Is DATABASE_URL right, and are all migrations applied?`);
    process.exitCode = 1;
  }
}
