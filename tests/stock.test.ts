// Searches in Wikimedia Commons, and what a model says about pictures.
import { afterEach, describe, expect, it, vi } from "vitest";
import { openCommons, userAgent } from "../apps/web/src/lib/commons.ts";
import { creditFor, plain } from "../apps/web/src/lib/licence.ts";
import { readStill, searchCommons, searchWords } from "../apps/web/src/lib/stock.ts";
import { readLook, readPicks } from "../packages/editorial/src/index.ts";
import { commonsFile, commonsVideo } from "./fixtures/commons.ts";

const CONTACT = "https://app.example/contact";
type Answer = object | number | Response | Error;

/** Wikimedia with these answers, one after another. The waits take no time but are noted. */
function wiki(answers: Answer[], { seconds = 100 } = {}) {
  const waits: number[] = [];
  let open = 0;
  let clock = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const send = vi.fn<typeof fetch>(async () => {
    expect(open, "one request at a time").toBe(0);
    open += 1;
    await Promise.resolve();
    open -= 1;
    const answer = answers.shift() ?? { batchcomplete: true };
    if (answer instanceof Error) throw answer;
    if (answer instanceof Response) return answer;
    return typeof answer === "number" ? new Response("Too many requests", { status: answer }) : Response.json(answer);
  });
  const commons = openCommons({
    contact: CONTACT, until: clock + seconds * 1_000, send,
    pause: async (ms) => {
      waits.push(ms);
      clock += ms;
    },
  });
  return { commons, send, waits, params: (call: number) => new URL(String(send.mock.calls[call]![0])).searchParams };
}
const found = (...pages: object[]) => ({ batchcomplete: true, query: { pages: pages.map((page, index) => ({ index: index + 1, ...page })) } });
afterEach(() => vi.restoreAllMocks());

describe("asking Wikimedia", () => {
  it("names the app and a contact, and sends the words only as one value", async () => {
    const { commons, send, params } = wiki([]);
    expect(await searchCommons(commons, "Cat&maxlag=99 OR -dog filetype:audio", true)).toEqual([]);
    expect(params(0).get("gsrsearch")).toBe("cat maxlag 99 or dog filetype audio filetype:bitmap");
    expect(params(1).get("gsrsearch")).toBe("cat maxlag 99 or dog filetype audio filetype:video");
    for (const [name, value] of [["maxlag", "5"], ["gsrnamespace", "6"], ["generator", "search"]] as const) expect(params(0).getAll(name)).toEqual([value]);
    for (const [address, init] of send.mock.calls) {
      expect(String(address)).toMatch(/^https:\/\/commons\.wikimedia\.org\/w\/api\.php\?/);
      expect(new Headers(init?.headers).get("user-agent")).toBe(`ReelChemy/1.0 (${CONTACT})`);
      expect(init?.redirect).toBe("manual");
    }
    expect(searchWords("  Zoë’s Café, घर! ")).toBe("zoë’s café घर");
    expect(await searchCommons(commons, "?!", false)).toEqual([]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("waits as long as it is told, and longer each time", async () => {
    const lag = Response.json({ error: { code: "maxlag", info: "Waiting", lag: 7 } }, { headers: { "retry-after": "5" } });
    const busy = new Response("You are making too many requests", { status: 429, headers: { "retry-after": "31" } });
    const { commons, send, waits } = wiki([lag, busy, { error: { code: "cirrussearch-too-busy-error" } }, found(commonsFile())]);
    expect(await searchCommons(commons, "lake", true)).toHaveLength(1);
    expect(waits).toEqual([5_000, 31_000, 8_000]);
    // The fifth request is for videos.
    expect(send).toHaveBeenCalledTimes(5);
  });

  it("gives up after a few attempts, and then asks for nothing else", async () => {
    const { commons, send, waits } = wiki([429, 500, new Error("offline"), 503]);
    expect(await searchCommons(commons, "lake", false)).toBeNull();
    expect(waits).toEqual([2_000, 4_000, 8_000]);
    expect(await searchCommons(commons, "tree", false)).toBeNull();
    expect(await readStill(commons, "https://upload.wikimedia.org/a.jpg")).toBeNull();
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("never waits past its time", async () => {
    const { commons, send, waits } = wiki([new Response(null, { status: 429, headers: { "retry-after": "3600" } })], { seconds: 60 });
    expect(await searchCommons(commons, "lake", false)).toBeNull();
    expect([waits, send.mock.calls.length]).toEqual([[], 1]);
  });

  it("does not take an error or another page for an empty answer", async () => {
    for (const answer of [302, 404, { error: { code: "badvalue" } }, {}, { query: { pages: "none" } }, new Response("<html>")]) {
      expect(await searchCommons(wiki(Array.from({ length: 4 }, () => (answer instanceof Response ? new Response("<html>") : answer))).commons, "cat", false)).toBeNull();
    }
    expect(await searchCommons(wiki([]).commons, "cat", false)).toEqual([]);
  });

  it("goes without one still, but goes on with the others", async () => {
    const image = () => new Response(new Uint8Array(3), { headers: { "content-type": "image/jpeg" } });
    const { commons } = wiki([500, 404, image()]);
    const stills = [];
    for (const n of [1, 2, 3]) stills.push(await readStill(commons, `https://upload.wikimedia.org/${n}.jpg`));
    expect(stills).toEqual([null, null, { type: "image/jpeg", base64: "AAAA" }]);
  });

  it("shows the model only small pictures", async () => {
    const still = (type: string, size: number, status = 200) =>
      readStill(wiki([new Response(new Uint8Array(size), { status, headers: { "content-type": type } })]).commons, "https://upload.wikimedia.org/a");
    expect(await still("image/jpeg; charset=x", 3)).toEqual({ type: "image/jpeg", base64: "AAAA" });
    expect(await still("text/html", 3)).toBeNull();
    expect(await still("image/png", 350_001)).toBeNull();
    expect(await still("image/png", 3, 206)).toBeNull();
  });
});

describe("what is found", () => {
  it("takes videos first, then photos, and shorter words only if there is nothing", async () => {
    const some = wiki([found(commonsVideo({ name: "V.webm" })), found(commonsFile({ name: "P.jpg" }))]);
    expect((await searchCommons(some.commons, "calm lake morning", false))!.map(({ title, contentType }) => [title, contentType])).toEqual([["V.webm", "video/mp4"], ["P.jpg", "image/jpeg"]]);
    const none = wiki([]);
    expect(await searchCommons(none.commons, "calm lake morning", false)).toEqual([]);
    expect([0, 1, 2, 3].map((n) => none.params(n).get("gsrsearch"))).toEqual([
      "calm lake morning filetype:video", "calm lake morning filetype:bitmap", "calm lake filetype:video", "calm lake filetype:bitmap",
    ]);
    const full = wiki([found(...[1, 2, 3, 4, 5].map((n) => commonsVideo({ name: `${n}.webm` })))]);
    expect(await searchCommons(full.commons, "lake", false)).toHaveLength(4);
    expect(full.send).toHaveBeenCalledTimes(1);
    // Half a name is another person.
    const named = wiki([]);
    await searchCommons(named.commons, "Ann Maria Lee", true);
    expect(named.send).toHaveBeenCalledTimes(2);
  });

  it("keeps the order of the search, and what is needed to name the author", async () => {
    const { commons } = wiki([{ query: { pages: [{ index: 2, ...commonsFile({ name: "B.jpg" }) }, { index: 1, ...commonsFile({ name: "A.jpg", licence: "CC BY 2.0" }) }] } }]);
    const files = await searchCommons(commons, "Ann", true);
    expect(files!.map(({ title }) => title)).toEqual(["A.jpg", "B.jpg"]);
    expect(files![0]).toEqual({
      title: "A.jpg", contentType: "image/jpeg", credit: "Ann Lee, CC BY 2.0, via Wikimedia Commons", pageUrl: "https://commons.wikimedia.org/wiki/File:A.jpg",
      fileUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/A.jpg/1280px-A.jpg", stillUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/A.jpg/500px-A.jpg",
    });
  });

  it("takes the smallest video that is still sharp, and none that is too large, short or strange", async () => {
    const pick = async (change: Parameters<typeof commonsVideo>[0]) => (await searchCommons(wiki([found(commonsVideo(change))]).commons, "x", false))?.find(({ contentType }) => contentType === "video/mp4")?.fileUrl.split("/").at(-1);
    const made = (side: number, more = {}) => ({ src: `https://upload.wikimedia.org/${side}p.webm`, type: 'video/webm; codecs="vp9, opus"', width: (side * 16) / 9, height: side, bandwidth: 2_000_000, ...more });
    expect(await pick({ derivatives: [made(1_080), made(720), made(480), made(240)] })).toBe("720p.webm");
    expect(await pick({ size: 400_000_000, derivatives: [made(480), made(240)] })).toBe("480p.webm");
    expect(await pick({ derivatives: [made(720, { type: "application/vnd.apple.mpegurl" }), made(720, { src: "https://evil.example/720p.webm" }), { odd: true }] })).toBe("V.webm");
    expect(await pick({ name: "V.ogv", mime: "application/ogg" })).toBe("V.ogv");
    expect(await pick({ name: "V.mpg", mime: "video/mpeg" })).toBeUndefined();
    expect(await pick({ size: 150_000_001 })).toBeUndefined();
    expect(await pick({ duration: 600, size: 400_000_000, derivatives: [made(720)] })).toBe("720p.webm");
    expect(await pick({ duration: 601, size: 400_000_000, derivatives: [made(720)] })).toBeUndefined();
    expect(await pick({ duration: 1.4 })).toBeUndefined();
    expect(await pick({ width: 426, height: 240 })).toBeUndefined();
  });

  it("refuses files from elsewhere, drawings and small photos", async () => {
    for (const change of [{ thumb: "https://evil.example/a.jpg" }, { thumb: "http://upload.wikimedia.org/a.jpg" }, { page: "https://evil.example/wiki" }, { mime: "image/svg+xml" }, { width: 500, height: 400 }]) {
      expect(await searchCommons(wiki([found(commonsFile(change))]).commons, "x", true), JSON.stringify(change)).toEqual([]);
    }
  });
});

describe("licences", () => {
  const read = (fields: Record<string, string>) => creditFor(Object.fromEntries(Object.entries({ Artist: "Ann", ...fields }).map(([name, value]) => [name, { value }])));

  it("takes public domain, CC0 and CC BY of any version", () => {
    for (const [name, code] of [["Public domain", "pd"], ["CC0", "cc0"], ["CC BY 1.0", "cc-by-1.0"], ["CC BY 2.5", "cc-by-2.5"], ["CC BY 3.0 us", "cc-by-3.0-us"], ["CC BY 4.0", "cc-by-4.0"]] as const) {
      expect(read({ LicenseShortName: name, License: code }), name).toBe(`Ann, ${name}, via Wikimedia Commons`);
    }
    expect(read({ LicenseShortName: "CC BY 4.0", LicenseUrl: "https://creativecommons.org/licenses/by/4.0", UsageTerms: "Creative Commons Attribution 4.0" })).not.toBeNull();
  });

  it("refuses every other one, and what is unclear", () => {
    for (const name of [
      "CC BY-SA 4.0", "CC BY-SA 3.0", "CC SA 1.0", "CC BY-NC 2.0", "CC BY-ND 2.0", "CC BY-NC-SA 4.0", "GFDL", "GFDL 1.2", "FAL", "Attribution", "Copyrighted free use",
      "No restrictions", "CC BY", "CC BY 4.0 or CC BY-SA 4.0", "CC BY 4.0-3.0", "Not public domain", "GPL", "Fair use", "MIT", " ",
    ]) expect(read({ LicenseShortName: name }), name).toBeNull();
    expect(read({})).toBeNull();
    expect(creditFor(undefined)).toBeNull();
    // Two fields that contradict each other.
    for (const other of [
      { License: "cc-by-sa-4.0" }, { License: "gfdl" }, { UsageTerms: "Creative Commons Attribution-Share Alike 4.0" }, { UsageTerms: "Non-commercial use only" },
      { LicenseUrl: "https://creativecommons.org/licenses/by-sa/4.0" }, { LicenseUrl: "https://evil.example/by/4.0" }, { NonFree: "true" },
    ]) expect(read({ LicenseShortName: "CC BY 4.0", ...other }), JSON.stringify(other)).toBeNull();
  });

  it("needs an author for CC BY only, and cleans the name", () => {
    expect(read({ LicenseShortName: "CC BY 4.0", Artist: "<span></span>" })).toBeNull();
    expect(read({ LicenseShortName: "CC0", Artist: "" })).toBe("Unknown author, CC0, via Wikimedia Commons");
    expect(read({ LicenseShortName: "CC BY 4.0", Attribution: "Photo by <b>Ann</b> / example.org" })).toBe("Photo by Ann / example.org, CC BY 4.0, via Wikimedia Commons");
    expect(plain("<a href='x'>Ann &amp;&#32;Lee</a>\n\u202e&#x1F600;", 80)).toBe("Ann & Lee 😀");
    expect(plain("&#1114112;x", 80)).toBe("x");
    expect(userAgent("a@example.org")).toBe("ReelChemy/1.0 (a@example.org)");
  });
});

describe("what a model saw", () => {
  it("keeps marks inside the picture and drops those without a place", () => {
    const marks = [
      { what: "500K followers", x: 54.6, y: 12.2, width: 15.1, height: 5.9 },
      { what: "over the edge", x: 90, y: -3, width: 40, height: 10 },
      { what: "outside", x: 120, y: 5, width: 5, height: 5 },
      { what: "no size", x: 1, y: 1 },
      "text",
    ];
    expect(readLook(`\`\`\`json\n${JSON.stringify({ shows: "A profile", marks })}\n\`\`\``)).toEqual({
      shows: "A profile",
      marks: [
        { what: "500K followers", region: { x: 54, y: 12, width: 16, height: 7 } },
        { what: "over the edge", region: { x: 90, y: 0, width: 10, height: 7 } },
      ],
    });
    expect(readLook(JSON.stringify({ shows: "A photo" }))).toEqual({ shows: "A photo", marks: [] });
    expect(readLook("I cannot see it.")).toBeNull();
  });

  it("reads one choice for each clip, or none", () => {
    const clips = [{ says: "a", search: "a", options: ["x", "y"] }, { says: "b", search: "b", options: ["z"] }];
    expect(readPicks('{"picks":[2,null]}', clips)).toEqual([1, null]);
    expect(readPicks('{"picks":[0,2]}', clips)).toEqual([null, null]);
    expect(readPicks('{"picks":[1]}', clips)).toBeNull();
  });
});
