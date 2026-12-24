// Searches in public libraries, and what a model says about pictures.
import { describe, expect, it, vi } from "vitest";
import { readStill, searchCoverr, searchWikimedia } from "../apps/web/src/lib/stock.ts";
import { readLook, readPicks } from "../packages/editorial/src/index.ts";

const answers = (...bodies: (object | number)[]) => {
  const send = vi.fn<typeof fetch>(async () => {
    const body = bodies.shift() ?? 500;
    return typeof body === "number" ? new Response(null, { status: body }) : Response.json(body);
  });
  return send;
};
const urlOf = (send: ReturnType<typeof answers>, call: number) => new URL(String(send.mock.calls[call]![0]));

describe("libraries", () => {
  it("sends the words of the model only as one value", async () => {
    const send = answers({ hits: [] });
    expect(await searchCoverr(send, "secret-key", "cat&filter=is_premium:true")).toEqual([]);
    const url = urlOf(send, 0);
    expect(url.searchParams.get("query")).toBe("cat&filter=is_premium:true");
    expect(url.searchParams.getAll("filter")).toEqual(["is_premium:false,is_ai_generated:false"]);
    expect(url.href).not.toContain("secret-key");
  });

  it("goes without a clip if a library is down or answers with something else", async () => {
    for (const answer of [429, 500, 302, { hits: "none" }, {}]) {
      expect(await searchCoverr(answers(answer), "key", "cat")).toEqual([]);
      expect(await searchWikimedia(answers(answer), "cat")).toEqual([]);
    }
  });

  it("takes only photos whose license asks nothing of the finished video", async () => {
    const file = (name: string, license: string, host = "thumb.wikimedia.org", mime = "image/jpeg") => ({
      title: `File:${name}`,
      imageinfo: [{
        mime, thumburl: `https://${host}/1280px-${name}`, descriptionurl: `https://commons.wikimedia.org/wiki/File:${name}`,
        extmetadata: { LicenseShortName: { value: license }, Artist: { value: "<a href='x'>Ann  Lee</a>" } },
      }],
    });
    const names = ["A b.jpg", "C.jpg", "D.jpg", "E.jpg", "F.jpg", "G.svg"];
    const send = answers(
      { query: { pages: names.map((name, i) => ({ index: i, pageimage: name.replace(" ", "_") })).reverse() } },
      {
        query: {
          pages: [
            file("F.jpg", "CC BY 4.0", "evil.example"), file("E.jpg", "CC BY-NC 2.0"), file("D.jpg", "CC0"), file("C.jpg", "CC BY-SA 4.0"),
            file("A b.jpg", "CC BY 2.0"), file("G.svg", "Public domain", undefined, "image/svg+xml"),
          ],
        },
      },
    );
    const found = await searchWikimedia(send, "Ann");
    // In the order of the articles.
    expect(found.map(({ title }) => title)).toEqual(["A b.jpg", "D.jpg"]);
    expect(found[0]).toMatchObject({ credit: "Ann Lee, CC BY 2.0, via Wikimedia Commons", stillUrl: "https://thumb.wikimedia.org/500px-A b.jpg" });
  });

  it("shows the model only small pictures", async () => {
    const still = (type: string, size: number, status = 200) =>
      readStill(async () => new Response(new Uint8Array(size), { status, headers: { "content-type": type } }), "https://cdn.coverr.co/a");
    expect(await still("image/jpeg; charset=x", 3)).toEqual({ type: "image/jpeg", base64: "AAAA" });
    expect(await still("text/html", 3)).toBeNull();
    expect(await still("image/png", 350_001)).toBeNull();
    expect(await still("image/png", 3, 206)).toBeNull();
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
