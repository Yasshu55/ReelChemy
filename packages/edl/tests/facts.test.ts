// The figures in a chart come from here and nowhere else, so what is not
// clearly one figure must not be read as one.
import { describe, expect, it } from "vitest";
import {
  compileInitialEdl,
  EdlOperationSchema,
  extractFacts,
  type TranscriptWord,
} from "../src/index.ts";

const spoken = (text: string) => text.split(" ").map((word, i) => ({ id: `w${i}`, text: word }));
/** Each figure as "40 minute/batch [forty minutes]". */
const read = (text: string) => {
  const words = spoken(text);
  return extractFacts(words).map(({ value, unit, per, wordIds }) => {
    const said = wordIds.map((id) => words.find((word) => word.id === id)?.text).join(" ");
    return `${value}${unit ? ` ${unit}` : ""}${per ? `/${per}` : ""} [${said}]`;
  });
};

describe("figures", () => {
  it.each([
    ["it took me forty minutes per batch.", "40 minute/batch [forty minutes]"],
    ["Now it takes ten minutes.", "10 minute [ten minutes.]"],
    ["that is 40 minutes.", "40 minute [40 minutes.]"],
    ["one minute is enough", "1 minute [one minute]"],
    ["a 40-minute call", "40 minute [40-minute]"],
    ["a forty-five minute call", "45 minute [forty-five minute]"],
    ["forty five clients", "45 client [forty five clients]"],
    ["a hundred and forty invoices", "140 invoice [hundred and forty invoices]"],
    ["two thousand five hundred boxes", "2500 box [two thousand five hundred boxes]"],
    ["1.5 million users", "1500000 user [1.5 million users]"],
    ["three point five hours", "3.5 hour [three point five hours]"],
    ["two and a half hours", "2.5 hour [two and a half hours]"],
    ["it costs $40 a month", "40 dollar/month [$40]"],
    ["it costs $1.1 million", "1100000 dollar [$1.1 million]"],
    ["Rs. 500 per day", "500 rupee/day [Rs. 500]"],
    ["it grew 40% every year", "40 percent/year [40%]"],
    ["forty per cent of them", "40 percent [forty per cent]"],
    ["it is 4x faster", "4 time [4x]"],
    ["three times a week", "3 time/week [three times]"],
    ["1,250 clients", "1250 client [1,250 clients]"],
    ["₹1,50,000 every month", "150000 rupee/month [₹1,50,000]"],
    ["40k followers", "40000 follower [40k followers]"],
    ["minus five degrees", "-5 degree [minus five degrees]"],
    ["it dropped to 40.", "40 [40.]"],
    ["forty of them", "40 [forty]"],
    ["40 minutos", "40 minuto [40 minutos]"],
    ["४० मिनट लगते हैं", "40 minute [४० मिनट]"],
    ["௪௦ நிமிடங்கள்", "40 minute [௪௦ நிமிடங்கள்]"],
    ["40 నిమిషాలు", "40 minute [40 నిమిషాలు]"],
  ])("%s", (text, figure) => {
    expect(read(text)).toEqual([figure]);
  });

  it("shares a unit that is said once for both ends", () => {
    expect(read("from forty to ten minutes")).toEqual(["40 minute [forty minutes]", "10 minute [ten minutes]"]);
    expect(read("from 40 minutes per batch to 10")).toEqual(["40 minute/batch [40 minutes]", "10 minute/batch [10 minutes]"]);
    expect(read("from $40 to $10")).toEqual(["40 dollar [$40]", "10 dollar [$10]"]);
  });

  it.each([
    "the one thing I know", "one of them", "one client",
    // ranges
    "forty to fifty minutes", "10-20 minutes", "two or three clients", "$40 to $60 a month",
    "between five and ten minutes", "between one hundred and two hundred clients",
    // parts of a figure
    "ten minutes thirty seconds", "ten minutes and thirty seconds", "half a million users", "two thirds of it",
    "a few hundred clients", "hundreds of hours", "one in ten people", "3 out of 4 people",
    // no single reading
    "nineteen eighty", "twenty twenty four", "three fifty", "five six people", "1.000 euros", "1,5 liters",
    "24/7 support", "at 10:30", "the 2nd time", "B2B", "the 1990s", "5m", "ten and a third",
  ])("reads nothing in: %s", (text) => {
    expect(read(text)).toEqual([]);
  });

  it("stops at a comma, and does not join what was cut apart", () => {
    expect(read("forty, minutes")).toEqual(["40 [forty,]"]);
    const words = spoken("forty um minutes").map((word, i) => ({ ...word, deleted: i === 1 }));
    expect(extractFacts(words)).toEqual([{ id: "fact_w0", value: 40, unit: "minute", per: null, wordIds: ["w0", "w2"] }]);
  });

  it("reads no figure into words that end in s", () => {
    expect(read("forty was enough and ten makes sense")).toEqual(["40 [forty]", "10 [ten]"]);
  });
});

describe("a heading", () => {
  const scene = {
    firstWordId: "a", lastWordId: "b", purpose: "x", layout: "speaker",
    framing: { move: "hold", wordId: null }, elements: [], reveals: [], returnsTo: null,
  };
  const accepts = (heading: string) =>
    EdlOperationSchema.safeParse({ op: "add_scene", scene: { ...scene, heading } }).success;

  it.each(["Before and after", "The creator's evening", "One simple change", "रोज़ का काम"])("may say: %s", (text) => {
    expect(accepts(text)).toBe(true);
  });
  it.each([
    "40 minutes", "४० मिनट", "Forty minutes saved", "Thousands saved", "One minute", "100%", "Lots of $", "½ off",
    '"Best tool"', "“Best tool”", "It’s ‘easy’", "It is 'easy'", "x".repeat(41), " ",
  ])("may not say: %s", (text) => {
    expect(accepts(text)).toBe(false);
  });
});

describe("the words a new project emphasizes", () => {
  const compile = (text: string) => {
    const words = spoken(text).map(({ id, text: word }, i): TranscriptWord => ({
      id, text: word, startMs: i * 200, endMs: i * 200 + 200, confidence: 1, isFiller: word === "um", timing: "measured",
    }));
    return compileInitialEdl(words, { sourceDurationMs: words.length * 200, silences: [] })
      .words.filter(({ emphasis }) => emphasis !== "none")
      .map(({ text: word, emphasis }) => (emphasis === "hook" ? `${word}!` : word));
  };

  it("are the figure or the strongest word of each sentence, wherever it stands", () => {
    expect(
      compile("Invoices ate my evenings. Every single week. It took me forty minutes per batch. It was that."),
    ).toEqual(["evenings.!", "single", "forty", "minutes"]);
  });

  it("are only figures in a language whose function words are unknown", () => {
    expect(compile("मुझे इसमें 40 मिनट लगते थे।")).toEqual(["मुझे!", "40", "मिनट"]);
    expect(compile("Das kostet mich jeden Abend Zeit.")).toEqual(["Das!"]);
  });

  it("still have a hook when no word stands out", () => {
    expect(compile("um it was him.")).toEqual(["it!"]);
  });

  it("never start with handwriting", () => {
    const { words } = compileInitialEdl(
      [{ id: "a", text: "Hello", startMs: 0, endMs: 500, confidence: 1, isFiller: false, timing: "measured" }],
      { sourceDurationMs: 500, silences: [] },
    );
    expect(Object.keys(words[0]!)).not.toContain("lettering");
  });
});
