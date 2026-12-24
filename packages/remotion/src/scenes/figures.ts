/*
 * How a figure is written. It must say exactly what the speaker said, so a
 * number is shortened only where that loses nothing.
 */

const SYMBOLS: Record<string, string> = { dollar: "$", euro: "€", pound: "£", rupee: "₹" };
/** Units with a short form that is the same for one and for many. */
const SHORT: Record<string, string> = {
  second: "sec", minute: "min", kilometer: "km", meter: "m", kilogram: "kg", gram: "g", gigabyte: "GB", megabyte: "MB",
};
const PLURALS: Record<string, string> = { person: "people", foot: "feet", inch: "inches" };
const plain = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

function plural(unit: string): string {
  if (PLURALS[unit]) return PLURALS[unit];
  if (!/^[a-z]+$/.test(unit)) return unit;
  if (/[^aeiou]y$/.test(unit)) return `${unit.slice(0, -1)}ies`;
  return /(s|x|ch|sh)$/.test(unit) ? `${unit}es` : `${unit}s`;
}

export function writeNumber(value: number): string {
  for (const [size, letter] of [[1e9, "B"], [1e6, "M"]] as const) {
    const short = value / size;
    if (short >= 1 && Number(short.toFixed(2)) === short) return `${plain.format(short)}${letter}`;
  }
  return plain.format(value);
}

/** "40 min", "$1,200", "79%", "4×". */
export function writeFigure(value: number, unit: string): string {
  const number = writeNumber(value);
  if (SYMBOLS[unit]) return `${SYMBOLS[unit]}${number}`;
  if (unit === "percent") return `${number}%`;
  if (unit === "time") return `${number}×`;
  return `${number} ${SHORT[unit] ?? (value === 1 ? unit : plural(unit))}`;
}

/** The number while its bar grows. Ends on the exact value. */
export function countTo(value: number, share: number): number {
  if (share >= 1) return value;
  // As many decimals as the value has, so the digits do not flicker.
  const decimals = Math.min(3, (String(value).split(".")[1] ?? "").length);
  return Number((value * share).toFixed(decimals));
}
