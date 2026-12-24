import type { Fact, WordToken } from "./schema.ts";

/*
 * Reads the figures a speaker gives (SPEC.md §4, Facts). This is the only
 * source of the numbers in a chart. When it is unsure what was meant, it reads
 * nothing: a missing chart is better than a wrong one.
 */

type SpokenWord = Pick<WordToken, "id" | "text"> & { deleted?: boolean };

/** A word, or a part of one such as "40" in "40-minute". */
interface Token {
  wordId: string;
  text: string;
  lower: string;
  /** A comma, a full stop or similar follows. */
  endsClause: boolean;
}

/* ---------------------------------- Units --------------------------------- */

const aliases = (unit: string, ...names: string[]): [string, string][] =>
  [unit, `${unit}s`, ...names].map((name) => [name, unit]);

const PERIODS = new Map([
  ...aliases("second", "sec", "secs"),
  ...aliases("minute", "min", "mins", "मिनट", "நிமிடம்", "நிமிடங்கள்", "నిమిషం", "నిమిషాలు"),
  ...aliases("hour", "hr", "hrs", "घंटा", "घंटे", "மணிநேரம்", "గంట", "గంటలు"),
  ...aliases("day", "दिन", "நாள்", "நாட்கள்", "రోజు", "రోజులు"),
  ...aliases("night"),
  ...aliases("week"),
  ...aliases("month"),
  ...aliases("year", "yr", "yrs"),
]);
const UNITS = new Map([
  ...PERIODS,
  ...aliases("percent", "%", "٪", "प्रतिशत", "சதவீதம்", "శాతం"),
  ...aliases("time", "x", "×"),
  ...aliases("dollar", "$", "usd"),
  ...aliases("rupee", "₹", "rs", "inr", "रुपये", "ரூபாய்", "రూపాయలు"),
  ...aliases("euro", "€", "eur"),
  ...aliases("pound", "£", "gbp"),
  ...aliases("cent"),
  ...aliases("person", "people"),
  ...aliases("mile"),
  ...aliases("kilometer", "kilometre", "kilometres", "km", "kms"),
  ...aliases("meter", "metre", "metres"),
  ...aliases("inch", "inches"),
  ...aliases("foot", "feet"),
  ...aliases("kilogram", "kilo", "kilos", "kg", "kgs"),
  ...aliases("gram"),
  ...aliases("gigabyte", "gb"),
  ...aliases("megabyte", "mb"),
  // Plurals that the rule in singular() gets wrong.
  ...aliases("movie"),
  ...aliases("cookie"),
  ...aliases("calorie"),
]);
/** Written before the figure. */
const CURRENCIES = new Set(["$", "₹", "€", "£", "rs", "inr", "usd", "eur", "gbp"]);
/** One figure in two parts, such as "ten minutes thirty seconds". */
const PARTS = new Set([
  "year month", "week day", "day hour", "hour minute", "minute second",
  "foot inch", "dollar cent", "kilogram gram", "pound cent", "euro cent",
]);
/** End in s without being a thing one can count. */
const NOT_UNITS = new Set(
  ("was has does yes his hers ours yours theirs plus minus versus always sometimes perhaps besides " +
    "towards ones others halves thirds quarters fifths tenths means makes takes gets goes comes looks " +
    "seems says gives works needs wants sounds feels hundreds thousands millions billions").split(" "),
);
const MAX_UNIT_LENGTH = 24;

function singular(word: string): string {
  if (/(ss|us|is)$/.test(word)) return word;
  if (/(ch|sh|x|ss|zz)es$/.test(word)) return word.slice(0, -2);
  if (/ies$/.test(word)) return `${word.slice(0, -3)}y`;
  return word.replace(/s$/, "");
}

/** The unit a word names, or null. Knows any English plural. */
function unitOf(word: string): string | null {
  const known = UNITS.get(word);
  if (known) return known;
  const isPlural = /^[a-z]{3,}s$/.test(word) && !/(ss|us|is)$/.test(word) && !NOT_UNITS.has(word);
  return isPlural && word.length <= MAX_UNIT_LENGTH ? singular(word) : null;
}

/* --------------------------------- Numbers -------------------------------- */

const ONES = "zero one two three four five six seven eight nine".split(" ");
const TEENS = "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES = new Map([
  ["dozen", 12],
  ["thousand", 1e3],
  ["lakh", 1e5],
  ["million", 1e6],
  ["crore", 1e7],
  ["billion", 1e9],
]);
const SHORT_SCALES = new Map([["k", 1e3], ["K", 1e3], ["M", 1e6], ["B", 1e9]]);
const DIGIT = /\p{Nd}/u;

/** Every script keeps its ten digits in a row, so the position is the value. */
function toAsciiDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => {
    const code = digit.codePointAt(0) ?? 0;
    let zero = code;
    while (DIGIT.test(String.fromCodePoint(zero - 1))) zero -= 1;
    return String((code - zero) % 10);
  });
}

/** Refuses "1.000", which is a thousand in some countries and one in others. */
function readDigits(text: string): number | null {
  const isGrouped = /^\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?$/.test(text);
  const isPlain = /^\d+(\.\d+)?$/.test(text) && !/^[1-9]\d{0,2}\.\d{3}$/.test(text);
  return isGrouped || isPlain ? Number(text.replaceAll(",", "")) : null;
}

type NumberPart =
  /** `isComplete` after "40%", but not after "$40", which "million" may follow. */
  | { kind: "digits"; value: number; unit: string | null; isComplete: boolean }
  | { kind: "ones" | "teens" | "tens" | "hundred" | "scale"; value: number };

function numberPart({ text, lower }: Token): NumberPart | null {
  if (ONES.includes(lower)) return { kind: "ones", value: ONES.indexOf(lower) };
  if (TEENS.includes(lower)) return { kind: "teens", value: TEENS.indexOf(lower) + 10 };
  if (TENS.includes(lower)) return { kind: "tens", value: (TENS.indexOf(lower) + 2) * 10 };
  if (lower === "hundred") return { kind: "hundred", value: 100 };
  const scale = SCALES.get(lower);
  if (scale) return { kind: "scale", value: scale };

  const match = /^(-|−)?(\p{Sc})?(\d[\d.,]*)(\D*)$/u.exec(toAsciiDigits(text));
  if (!match) return null;
  const [, sign, currency, digits = "", suffix = ""] = match;
  const value = readDigits(digits);
  const short = SHORT_SCALES.get(suffix);
  const after = short || suffix === "" ? null : UNITS.get(suffix.toLowerCase());
  const before = currency ? UNITS.get(currency) : null;
  // An unknown sign or suffix, as in "2nd" or "5m".
  if (value === null || after === undefined || before === undefined || (after && before)) return null;
  return {
    kind: "digits",
    value: clean(value * (short ?? 1)) * (sign ? -1 : 1),
    unit: before ?? after,
    isComplete: after !== null,
  };
}

/** Removes the noise of binary fractions, as in 1.1 × 1000000. */
function clean(value: number): number {
  return Number(value.toPrecision(12));
}

interface Reading {
  /** Null if these words are numbers, but not one clear figure. */
  value: number | null;
  unit: string | null;
  /** The token after the last one read. */
  end: number;
}

/** Reads one run of number words such as "a hundred and forty". */
function readNumber(tokens: readonly Token[], start: number): Reading | null {
  let total = 0;
  let current: number | null = null;
  let last: NumberPart["kind"] | "decimal" | null = null;
  let lastScale = Infinity;
  let unit: string | null = null;
  let isClear = true;
  let i = start;

  for (let token = tokens[i]; token; token = tokens[i]) {
    const part = numberPart(token);
    if (!part) {
      const next = tokens[i + 1];
      const following = next ? numberPart(next) : null;
      if (token.endsClause || !following) break;
      if (token.lower === "and" && (last === "hundred" || last === "scale")) {
        if (following.kind === "digits") break;
      } else if (token.lower === "point" && current !== null && last !== "decimal") {
        let decimals = "";
        for (i += 1; tokens[i]; i += 1) {
          const digit = tokens[i - 1]?.endsClause && decimals ? -1 : ONES.indexOf(tokens[i]!.lower);
          if (digit < 0) break;
          decimals += digit;
        }
        if (decimals === "") isClear = false;
        else current = Number(`${current}.${decimals}`);
        last = "decimal";
        if (tokens[i - 1]?.endsClause) break;
        continue;
      } else {
        break;
      }
      i += 1;
      continue;
    }

    switch (part.kind) {
      case "digits":
        if (current === null) current = part.value;
        else isClear = false;
        unit = part.unit;
        break;
      case "ones":
      case "teens":
      case "tens":
        if (current === null) current = part.value;
        else if (last === "hundred" || (last === "tens" && part.kind === "ones" && part.value > 0)) {
          current += part.value;
        } else isClear = false;
        break;
      case "hundred":
      case "scale": {
        // "a hundred", but not "half a million" or "a few hundred".
        const isBare =
          i === start && tokens[i - 1]?.lower === "a" && !["half", "of"].includes(tokens[i - 2]?.lower ?? "");
        const count: number | null = current ?? (isBare ? 1 : null);
        if (count === null || (part.kind === "hundred" && count >= 100) || part.value >= lastScale) {
          isClear = false;
          current = null;
        } else if (part.kind === "hundred") {
          current = count * 100;
        } else {
          total += count * part.value;
          current = null;
          lastScale = part.value;
        }
        break;
      }
    }
    last = part.kind;
    i += 1;
    if (token.endsClause || (part.kind === "digits" && part.isComplete)) break;
  }
  if (last === null) return null;

  let value = total + (current ?? 0);
  if (!tokens[i - 1]?.endsClause) {
    const [and, article, fraction] = tokens.slice(i, i + 3).map(({ lower }) => lower);
    if (and === "and" && article === "a" && /^(half|third|quarter|fifth|tenth)$/.test(fraction ?? "")) {
      const part = fraction === "half" ? 0.5 : 0.25;
      if (total > 0 || last === "decimal" || !["half", "quarter"].includes(fraction ?? "")) isClear = false;
      value += part;
      i += 3;
    } else if (/^(half|halves|thirds?|quarters?|fifths?|tenths?)$/.test(tokens[i]?.lower ?? "")) {
      isClear = false;
    }
  }
  return { value: isClear && Number.isFinite(value) ? clean(value) : null, unit, end: i };
}

/** Whether a text states a number. "One" counts only with a unit. */
export function mentionsNumber(text: string): boolean {
  const words = [{ id: "text", text }];
  return (
    /\p{N}/u.test(text) ||
    extractFacts(words).length > 0 ||
    tokenize(words).some(
      (token) =>
        (token.lower !== "one" && numberPart(token) !== null) ||
        /^(hundred|thousand|lakh|million|crore|billion|dozen)s$/.test(token.lower),
    )
  );
}

/* ---------------------------------- Facts --------------------------------- */

function tokenize(words: readonly SpokenWord[]): Token[] {
  return words.flatMap(({ id, text, deleted }) => {
    if (deleted) return [];
    return text.normalize("NFC").split(/\s+/).flatMap((piece) => {
      const start = piece.replace(/^[\p{Ps}\p{Pi}"'¿¡]+/u, "");
      const body = start.replace(/(?:(?![%٪])\p{P})+$/u, "");
      const after = start.slice(body.length);
      const parts = body.split(/(?<=[\p{L}\p{M}\p{N}%])[-‐‑–](?=[\p{L}\p{N}\p{Sc}])/u);
      return parts.flatMap((part, index) => {
        if (part === "") return [];
        const lower = part.toLowerCase().replaceAll("’", "'");
        return {
          wordId: id,
          text: part,
          lower,
          // The dot in "Rs. 500" ends nothing.
          endsClause: index === parts.length - 1 && lower !== "rs" && /[,.;:!?…،؟।॥。！？—]/.test(after),
        };
      });
    });
  });
}

/** A figure with the tokens it was read from. `end` is exclusive. */
interface Figure extends Omit<Fact, "id" | "wordIds" | "value"> {
  value: number | null;
  start: number;
  /** After the unit, but before "per batch". */
  unitStart: number;
  unitEnd: number;
  end: number;
}

function readFigure(tokens: readonly Token[], at: number): Figure | null {
  const number = readNumber(tokens, at);
  if (!number) return null;
  let { value, unit } = number;
  let start = at;
  let end = number.end;
  const isOpen = (index: number) => !tokens[index - 1]?.endsClause;

  const before = tokens[at - 1];
  if (before && !before.endsClause && CURRENCIES.has(before.lower) && unit === null) {
    unit = UNITS.get(before.lower) ?? null;
    start -= 1;
  } else if (before && !before.endsClause && /^(minus|negative)$/.test(before.lower)) {
    const isSubtraction = at >= 2 && !tokens[at - 2]?.endsClause && numberOrUnit(tokens[at - 2]!);
    value = value === null || isSubtraction ? null : -value;
    start -= 1;
  }

  const unitStart = end;
  const next = tokens[end];
  if (next && isOpen(end)) {
    if (next.lower === "per" && tokens[end + 1]?.lower === "cent" && unit === null) {
      unit = "percent";
      end += 2;
    } else {
      const named = unitOf(next.lower);
      if (named && (unit === null || unit === named)) {
        unit = named;
        end += 1;
      }
    }
  }
  const unitEnd = end;

  let per: string | null = null;
  const [link, thing] = [tokens[end], tokens[end + 1]];
  if (link && thing && isOpen(end) && !link.endsClause) {
    const period = PERIODS.get(thing.lower);
    if (link.lower === "per" && /^\p{L}[\p{L}\p{M}]*$/u.test(thing.lower)) {
      per = (UNITS.get(thing.lower) ?? singular(thing.lower)).slice(0, MAX_UNIT_LENGTH);
    } else if (/^(a|an|each|every)$/.test(link.lower) && period) {
      per = period;
    }
    if (per) end += 2;
  }

  // "One" is mostly not a number: "one of them", "the one thing".
  const isLoneOne = end - start === 1 && tokens[start]?.lower === "one";
  if (isLoneOne || (value === 1 && tokens[at]?.lower === "one" && !UNITS.has(tokens[unitStart]?.lower ?? ""))) {
    value = null;
  }
  return { value, unit, per, start, unitStart, unitEnd, end };
}

function numberOrUnit(token: Token): boolean {
  return numberPart(token) !== null || unitOf(token.lower) !== null;
}

/**
 * The figures in the visible words, in the order they are said. Reads digits
 * of any script and English number words, with the unit after them. Leaves out
 * ranges, fractions, sums and anything else with more than one reading.
 */
export function extractFacts(words: readonly SpokenWord[]): Fact[] {
  const tokens = tokenize(words);
  const figures: Figure[] = [];
  for (let i = 0; i < tokens.length; ) {
    const figure = readFigure(tokens, i);
    if (figure) figures.push(figure);
    i = figure ? Math.max(figure.end, i + 1) : i + 1;
  }

  const unclear = new Set<Figure>();
  /** Words of a unit that is said once for two figures. */
  const borrowed = new Map<Figure, Figure>();
  figures.forEach((left, index) => {
    const right = figures[index + 1];
    if (!right || tokens[left.end - 1]?.endsClause) return;
    const between = tokens.slice(left.end, right.start);
    if (between.some((token) => token.endsClause)) return;
    const link = between.map(({ lower }) => lower).join(" ");
    const opening = tokens[left.start - 1]?.lower;

    const isCompound = /^(and)?$/.test(link) && PARTS.has(`${left.unit} ${right.unit}`);
    const isRange =
      (/^(to|or)$/.test(link) && !(link === "to" && opening === "from")) ||
      (link === "and" && opening === "between");
    const isPart = left.unit === null && /^(in|by|and|out of|plus|minus|times|over)$/.test(link);
    if (isCompound || isRange || isPart) {
      unclear.add(left).add(right);
    } else if (link === "to" && opening === "from") {
      // "from forty to ten minutes"
      if (left.unit === null && right.unit !== null) borrowed.set(left, right);
      if (right.unit === null && left.unit !== null) borrowed.set(right, left);
    }
  });

  const seen = new Set<string>();
  return figures.flatMap((figure) => {
    const { value, start, unitEnd } = figure;
    if (value === null || unclear.has(figure)) return [];
    const lender = borrowed.get(figure);
    const said = [
      ...tokens.slice(start, unitEnd),
      ...(lender ? tokens.slice(lender.unitStart, lender.unitEnd) : []),
    ];
    const wordIds = [...new Set(said.map(({ wordId }) => wordId))];
    const id = `fact_${wordIds[0]}`;
    if (seen.has(id)) return [];
    seen.add(id);
    const { unit, per } = lender ? { unit: lender.unit, per: figure.per ?? lender.per } : figure;
    return [{ id, value, unit, per, wordIds }];
  });
}
