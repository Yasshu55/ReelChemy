# SPEC.md — Talking-Head AI Short Video Editor (v1)

## 1. Product Overview & Core Architecture Philosophy
A production-grade, browser-based AI video editor for talking-head videos, vertical 9:16 or horizontal 16:9 (max 5 minutes). Users upload a raw clip; the system deterministically analyzes audio, strips dead silence and filler pauses, generates frame-accurate word-level captions, and opens an interactive studio where both **direct click-to-edit** and **natural-language AI prompts** mutate a single **Edit Decision List (EDL)** JSON document. Previews render live in the browser at $0 compute cost; 1080p MP4 exports run asynchronously on a serverless container worker.

**Auto Edit** (approved 2026-12-24, reasons in [docs/auto-edit.md](docs/auto-edit.md)) adds an editor's judgment on top. A model reads the whole transcript and proposes cuts, emphasis and scenes. The user reviews them once. Approved proposals become one new revision through the same reducer as every other edit. An unapproved proposal never changes the project.

### Strict v1 Scope
**In Scope (Core Engine First):**
- Custom `jose` sessions with Google OIDC and S256 PKCE. On Workers Free use Google only. Enable email/password registration and login only on Paid after measuring the hashing budget.
- Direct-to-R2 upload of MP4, MOV or WebM files, 1–524288000 bytes and up to 5 minutes inclusive, subject to §6.2.
- Worker-side media validation, normalization, silence detection and word-level transcription through `SttProvider`.
- Deterministic initial EDL generation (silence cuts + word-grouped captions + automatic emphasis). It needs no model and is always a usable video.
- Interactive Studio UI using `@remotion/player`:
  - Live scrubbing preview synced to the EDL.
  - 4 high-craft caption presets. `signature` is the default of new projects. `bold-pop`, `highlight-box` and `minimal-clean` stay as they are.
  - Direct manual controls: edit misspelled words, toggle word/segment cuts, switch caption preset/colors, adjust silence aggressiveness.
  - AI Prompt Sidebar: plain-English edits converted into Zod-validated JSON patches against the EDL, with versioned Undo/Redo.
  - Simple text title-card overlays. There are no sound effects (removed 2026-12-26).
- Async 1080p 30fps H.264 MP4 export via headless Remotion worker with progress polling and signed download URLs.
- Auto Edit:
  - Proposals with a reason for every cut and scene, and approval of all or some of them, with optional export of the approved revision.
  - Four layouts (full speaker, graphic over speaker, speaker in a corner, full graphic) and scenes built only from the vetted elements of §4.
  - Optional PNG and JPEG images that the user uploads to a project (§6.6).
  - Automatic B-roll, photos and short muted clips, from the Wikimedia Commons API only (§6.8).
  - Motion graphics that a model writes as one React component, under the rules of §7.10.
  - Private styles, made from a reference video that the user uploads and may use (§6.10).
  - Background music that the user uploads and confirms they may use, lowered under speech, and a small list of named transitions (§7.9, §7.7).
  - Later: reversible dialogue cleanup.
- LLM router for Claude, OpenAI and Gemini, with `LocalCliProvider` for development + Langfuse OTel tracing + the tokens, cost and time of every run in `pipeline_runs` (§7.11).

**Goal of the upgrade of 2026-12-26.** `claude-sonnet-5-6` at `high` effort makes a good finished video on its own, and is the default. `claude-opus-5-6` at `high` effort is the second model, to compare with it on the same raw clips. So every run records what it cost and how long it took, also through Claude Code on the owner's computer.

**Explicitly Out of Scope for v1 (Do Not Build Until Core Engine Ships):**
- Reading any website for B-roll. Files come only from the Wikimedia Commons API.
- Sound effects.
- Custom AI avatars or voice cloning.
- Multi-track arbitrary timeline dragging (keep timeline transcript-driven).
- More than 4 caption presets.
- Images, clips, voices or music made by a model, and stock media subscriptions.
- Code or markup written by a model, except the motion-graphic components of §7.10. Timestamps, frame numbers and coordinates of the source video are never written by a model: it names word IDs and gap IDs, and `applyPatch` checks everything.
- A second rendering engine beside Remotion.
- Team workspaces, social auto-publishing, or mobile-native apps.

---

## 2. Tech Stack & Runtime Boundaries

| Layer | Technology | Rationale & Constraints |
|---|---|---|
| **Web App & API** | Next.js (App Router, TypeScript, Tailwind CSS) | Deployed later via `@opennextjs/cloudflare` on Cloudflare Workers (`nodejs_compat`, pin a supported compatibility date verified in workerd). Do NOT use `export const runtime = "edge"`. |
| **Database & ORM** | Neon Postgres + Drizzle ORM (`@neondatabase/serverless` HTTP driver) | Serverless HTTP queries avoid Workers' cross-request TCP socket restrictions and have no 7-day auto-pause. |
| **Authentication** | Custom `jose` 6.x sessions on Web Crypto | Google OIDC with PKCE, ES256 access JWTs, opaque rotating refresh tokens and public JWKS. See §6.1. |
| **Object Storage** | Private Cloudflare R2 | Size-bound uploads and signed playback. Expire raw and derived inputs after seven days. |
| **Speech-to-Text** | `SttProvider` | Default Deepgram `model=nova-3&smart_format=true&utterances=true&filler_words=true&punctuate=true` or Sarvam `saaras:v4` with word timing, or Whisper on the worker's own machine and on Modal. Chosen for each project. See §7.2. |
| **Video Engine (Shared)** | Remotion 4.x (`@remotion/player` + `@remotion/renderer`) | Share one composition and edit schedule. Verify parity against decoded output (§7.4). |
| **Media & Render Worker** | Modal (Serverless Container: Debian Bookworm + Node 22 + FFmpeg + Chromium Headless Shell) | Handles two jobs: (1) `ingest` (`ffprobe`, FFmpeg `silencedetect`, PCM extraction and provider-neutral transcription) and (2) `render` (pre-bundled Remotion `renderMedia()` -> H.264 MP4 -> upload to R2). Also runnable locally via Docker/Node during dev. |
| **LLM Gateway** | `LlmProvider` abstraction, Vercel AI SDK for two vendors | `AnthropicProvider` (Claude through plain `fetch`, streamed), `ApiProvider` (OpenAI and Google Gemini) and, for development only, `LocalCliProvider` (`claude -p`). Another local tool, such as Codex, is refused until its isolation and its token counts are proven with the installed version. Which models there are comes from settings (§7.8). |
| **Generated graphics** | esbuild and a syntax-tree check in the media worker, drawn by Remotion in its headless browser | See §7.10. Never runs in the browser of a user. |
| **Observability** | Langfuse (OTLP over HTTP, sent by `tracing.ts`) + Postgres `pipeline_runs` table | Tracks input, cache, output and thinking tokens, effort, retries, latency and USD cost of every call, and sums them up for each video (§7.11). |


---

## 3. Repository Structure (pnpm Monorepo)

```text
/
├── SPEC.md
├── AGENTS.md
├── PLAN.md                        # Generated atomic task checklist (tracked per layer)
├── package.json                   # pnpm workspaces
├── pnpm-workspace.yaml
├── styles/                        # One folder for each look of a video, see "Styles" in §4
├── packages/
│   ├── edl/                       # ZERO runtime dependencies except zod
│   │   ├── src/
│   │   │   ├── schema.ts          # EdlV1, EdlPatchResponseSchema Zod schemas & TS types
│   │   │   ├── timeline.ts        # Deterministic math: keepSegments -> output timeline mapping
│   │   │   ├── patcher.ts         # Pure deterministic applyPatch(edl, patch, analysis) + validation
│   │   │   ├── facts.ts           # Figures the speaker gives, read from the words
│   │   │   ├── scenes.ts          # Scene ranges, reveals and whether a scene still holds
│   │   │   ├── emphasis.ts        # Which words a new project emphasizes
│   │   │   ├── normalize.ts       # Provider-neutral timestamp repair
│   │   │   └── compiler.ts        # Normalized transcript + source silences + measured duration
│   │   └── tests/                 # Vitest unit tests (frame math, patching, edge cases)
│   ├── editorial/                 # The editing skill: no I/O, no vendor, only zod and edl
│   │   └── src/                   # Versioned instructions, examples, scene catalog, rubric
│   └── remotion/                  # Shared video composition used by web Player & Modal worker
│       ├── src/
│       │   ├── Root.tsx
│       │   ├── TalkingHeadComp.tsx # Maps EDL keepSegments, captions, overlays, music
│       │   ├── splice.ts          # Shared PCM join math
│       │   ├── captions/          # BoldPop.tsx, HighlightBox.tsx, MinimalClean.tsx, Signature.tsx
│       │   ├── scenes/            # Layouts and one component per element kind
│       │   └── overlays/          # TitleCard.tsx
│       └── public/                # fonts/, with their licenses
├── apps/
│   └── web/                       # Next.js App Router app
│       ├── open-next.config.ts
│       ├── wrangler.jsonc
│       ├── drizzle.config.ts
│       ├── src/
│       │   ├── db/                # Drizzle client + schema.ts + migrations
│       │   ├── lib/
│       │   │   ├── auth.ts        # Custom jose access verification
│       │   │   ├── r2.ts          # Presigned PUT/GET helpers
│       │   │   ├── worker.ts      # Dispatches ingest/render jobs (local HTTP or Modal webhook)
│       │   │   ├── llm/
│       │   │   │   ├── types.ts
│       │   │   │   ├── local-client.ts # Authenticated dev loopback client only
│       │   │   │   ├── api-provider.ts # Vercel AI SDK: OpenAI and Gemini
│       │   │   │   ├── director.ts    # Asks a provider for a proposal, with packages/editorial
│       │   │   │   ├── prices.ts      # What a call costs through the API, with dates
│       │   │   │   ├── tracing.ts     # Redacted Langfuse traces
│       │   │   │   └── index.ts
│       │   │   ├── run-report.ts  # What an automatic edit cost, as a table and as CSV
│       │   │   └── telemetry.ts   # pipeline_runs logger
│       │   ├── app/
│       │   │   ├── (auth)/        # login, signup
│       │   │   ├── dashboard/     # start box, progress, finished video, project list, runs/ with costs and times
│       │   │   ├── editor/[id]/   # Studio UI: Remotion Player + Transcript + AI Chat
│       │   │   ├── benchmarks/    # Static public eval viewer (built in final layer)
│       │   │   └── api/           # REST routes (see Section 6)
├── workers/
│   └── media-worker/              # Local Node/Docker runner + Modal Python entrypoint
│       ├── Dockerfile             # node:22-bookworm-slim + Chromium libs + FFmpeg + pre-bundled Remotion
│       ├── modal_app.py           # Modal functions wrapping ingest.ts & render.ts
│       ├── dev/                   # Isolated CLI server and LocalCliProvider
│       ├── src/
│       │   ├── stt/               # index.ts, deepgram.ts, sarvam.ts, batch.ts, whisper.ts
│       │   ├── asset.ts           # Checks and normalizes one uploaded image
│       │   ├── ingest.ts          # ffprobe -> silence detect -> extract audio -> SttProvider -> callback
│       │   ├── render.ts          # selectComposition + renderMedia -> R2 upload -> callback
│       │   └── local-server.ts    # Lightweight localhost HTTP server for $0 local dev without Modal
└── evals/                         # Built in final layer: Golden dataset, runner, judge rubric
```

---

## 4. Core Data Contract: EDL JSON Schema (`EdlV1`)

All absolute timestamps in the EDL are in **integer milliseconds** relative to the **original raw source video (`sourceMs`)**. The deterministic helper in `packages/edl/src/timeline.ts` computes the compressed output timeline (`outputMs` and `outputFrame` at `30 fps`) from `keepSegments`. LLMs NEVER compute output frame math directly—they reference `wordId` or `segmentId`. Durations and thresholds are relative settings. Use half-open intervals `[startMs,endMs)`.

```typescript
// packages/edl/src/schema.ts (Canonical Blueprint)
import { z } from "zod";

export const CaptionPresetSchema = z.enum([
  "bold-pop",
  "highlight-box",
  "minimal-clean",
  "signature",
]);

// Sound effects were removed on 2026-12-26. Old documents still hold them, so they
// still parse, exactly as they were, and make no sound. Nothing writes them anymore.
export const SfxTypeSchema = z.enum(["whoosh", "pop", "ding", "thud", "pen", "paper", "tick", "count", "rise"]);

export const WordTokenSchema = z.strictObject({
  id: z.string().trim().min(1),                  // Stable ID e.g. "w_0001"
  text: z.string().trim().min(1).max(64), // Editable display word
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
  confidence: z.number().min(0).max(1).nullable(),
  timing: z.enum(["measured", "interpolated"]),
  isFiller: z.boolean().default(false),
  deleted: z.boolean().default(false),
  emphasis: z.enum(["none", "accent", "hook"]).default("none"),
  lettering: z.enum(["sans", "script"]).optional(),
  userSet: z.array(z.enum(["text", "deleted", "emphasis", "lettering"])).optional(),
});

export const KeepSegmentSchema = z.strictObject({
  id: z.string().trim().min(1),                  // e.g. "seg_0_1200"
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
});

export const CaptionStyleSchema = z.strictObject({
  preset: CaptionPresetSchema.default("bold-pop"), // Old documents. New ones say "signature"
  positionY: z.number().min(15).max(85).default(72), // % from top
  fontSize: z.number().int().min(36).max(96).default(62),
  wordsPerLine: z.number().int().min(1).max(5).default(3),
  textColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#FFFFFF"),
  highlightColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default("#FACC15"),
  uppercase: z.boolean().default(true),
});

export const TitleOverlaySchema = z.strictObject({
  id: z.string().trim().min(1),
  text: z.string().trim().min(1).max(80),
  anchorWordId: z.string().trim().min(1),        // Appears when this word starts
  durationMs: z.number().int().min(500).max(6000).default(2200),
  position: z.enum(["top", "center"]).default("top"),
  scale: z.number().min(0.6).max(1.8).default(1.0),
});

export const SfxCueSchema = z.strictObject({
  id: z.string().trim().min(1),
  type: SfxTypeSchema,
  anchorWordId: z.string().trim().min(1),        // Plays at this word's startMs
  volume: z.number().min(0.1).max(1.0).default(0.6),
});

export const EdlV1Schema = z.strictObject({
  version: z.literal(1),
  meta: z.strictObject({
    fps: z.literal(30),
    width: z.literal([1080, 1920]),              // 1080x1920 (vertical) or 1920x1080 (horizontal), nothing else
    height: z.literal([1920, 1080]),
    sourceDurationMs: z.number().int().positive().max(300000),
    picture: PictureSizeSchema.optional(),       // width and height of master.mp4. Old documents have none
  }),
  silenceThresholdMs: z.number().int().min(150).max(1500).default(150),
  paddingMs: z.number().int().min(0).max(200).default(60),
  manualCuts: z.array(KeepSegmentSchema).default([]),
  keepSegments: z.array(KeepSegmentSchema).min(1),
  words: z.array(WordTokenSchema),
  captionStyle: CaptionStyleSchema,
  overlays: z.array(TitleOverlaySchema).max(8).default([]),
  sfx: z.array(SfxCueSchema).max(60).default([]),   // Old documents only. Never played
  protectedGaps: z.array(KeepSegmentSchema).max(200).optional(),
  speakerFocus: z.strictObject({ x: Percent, y: Percent }).optional(), // integers 0–100
  facts: z.array(FactSchema).max(100).optional(),
  scenes: z.array(SceneSchema).max(80).optional(),
  views: z.array(ViewSchema).max(600).optional(),   // ordered, no overlap. See "People"
  style: StyleSchema.optional(),                    // a copy of the chosen folder. See "Styles"
  music: MusicSchema.optional(),                    // {assetId, volume 0.05–1, duck 0–1}. See §7.9
  showCredits: z.boolean().optional(),              // Absent means no. See §6.8
});
```

### People

A view is one shot of the source and who is shown in it: `{id, startMs, endMs, faces, show}`. `faces` has up to 8 boxes in percent of the picture, from left to right. Each covers every place where that face is during the shot. The worker finds them (§7.1), the first EDL copies them, and no operation changes them. `show` is `all` (the default), `whole` (the whole picture) or the position of one face. The user chooses who is shown. A model never does. How it is drawn is worked out from the faces and the window (§7.7), so no crop is stored.

### Scenes, facts and lettering

Every Auto Edit field is optional and has no default. A document without them is a legacy document: it stays valid, parses to exactly itself and draws exactly as before (`packages/remotion/tests/legacy.test.tsx`). The reducer adds a field only when an operation sets it.

```typescript
// Id, WordIds (unique, nonempty), Uuid and Percent (integer 0–100) are shared field rules.
export const FactSchema = z.strictObject({
  id: Id,                                   // "fact_" + the first word's ID
  value: z.number().finite(),
  unit: z.string().trim().min(1).max(24).nullable(), // Canonical, e.g. "minute", "percent"
  per: z.string().trim().min(1).max(24).nullable(), // "batch" in "minutes per batch"
  wordIds: WordIds,                         // The words that say it
});

export const SceneElementSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("asset"), version: z.literal(1), assetId: Uuid,
    treatment: z.enum(["card", "stack"]) }),
  z.strictObject({ kind: z.literal("paper_stack"), version: z.literal(1) }),
  z.strictObject({ kind: z.literal("comparison"), version: z.literal(1),
    factIds: z.array(Id).min(2).max(4),
    result: z.strictObject({ operation: z.enum(["difference", "sum", "ratio"]),
      factId: Id.nullable() }).nullable() }),
  z.strictObject({ kind: z.literal("takeaway"), version: z.literal(1),
    wordIds: WordIds.max(6) }),
  z.strictObject({ kind: z.literal("evidence"), version: z.literal(1), // Pictures that prove a claim
    pictures: z.array(z.strictObject({ assetId: Uuid, mark: z.strictObject({
      region: z.strictObject({ x: Percent, y: Percent, width: Percent, height: Percent }), // Inside the picture
      as: z.enum(["circle", "highlight"]) }).nullable() })).min(1).max(4) }),
  z.strictObject({ kind: z.literal("figure"), version: z.literal(1), factId: Id,
    grid: z.boolean(), labelWordIds: WordIds.max(6).nullable() }), // grid: percent only
  z.strictObject({ kind: z.literal("list"), version: z.literal(1), style: z.enum(["bullets", "numbers"]),
    rows: z.array(z.strictObject({ wordIds: WordIds.max(6), struck: z.boolean() })).min(2).max(6) }),
  z.strictObject({ kind: z.literal("card"), version: z.literal(1), role: z.enum(["name", "action"]),
    wordIds: WordIds.max(6), detailWordIds: WordIds.max(6).nullable() }),
  z.strictObject({ kind: z.literal("clip"), version: z.literal(1), assetId: Uuid, // Footage or a photo
    treatment: z.enum(["photo", "full"]),   // Full: one in band, one to three in cover, and nothing next to them
    labelWordIds: WordIds.max(4).nullable().optional() }), // Written on a full clip
  // Made of the speaker's words only. Every row comes when its words are said.
  z.strictObject({ kind: z.literal("phrase"), version: z.literal(1),
    wordIds: WordIds.min(3).max(12), bigWordIds: WordIds.max(4) }), // Big words are part of the phrase
  z.strictObject({ kind: z.literal("contrast"), version: z.literal(1), // Two sides. A line shows a direction
    rows: z.array(z.strictObject({ wordIds: WordIds.max(6), line: z.enum(LINE_SHAPES).nullable(), rejected: z.boolean() })).length(2) }),
  z.strictObject({ kind: z.literal("steps"), version: z.literal(1), form: z.enum(["chain", "loop", "climb"]),
    rows: z.array(z.strictObject({ wordIds: WordIds.max(6) })).min(2).max(5) }),
  z.strictObject({ kind: z.literal("curve"), version: z.literal(1), shape: z.enum(LINE_SHAPES), // No axis, no figures
    rows: z.array(z.strictObject({ wordIds: WordIds.max(6), at: z.enum(["start", "middle", "end"]) })).min(1).max(3) }),
  z.strictObject({ kind: z.literal("icons"), version: z.literal(1),
    rows: z.array(z.strictObject({ wordIds: WordIds.max(6), icon: z.enum(ICONS) })).min(1).max(4) }),
  z.strictObject({ kind: z.literal("chat"), version: z.literal(1),
    rows: z.array(z.strictObject({ wordIds: WordIds.max(16), side: z.enum(["left", "right"]) })).min(1).max(4) }),
  z.strictObject({ kind: z.literal("giant"), version: z.literal(1), // Behind the speaker's head. Alone, in the layout speaker
    wordIds: WordIds.max(3) }),
  z.strictObject({ kind: z.literal("chapter"), version: z.literal(1), // A part begins. Alone, in the layout graphic
    wordIds: WordIds.max(6), unit: z.enum(CHAPTER_UNITS).nullable() }), // "step", "tip", … The app counts
  z.strictObject({ kind: z.literal("generated"), version: z.literal(1), // Drawn by code of a model, §7.10
    assetId: Uuid, wordIds: WordIds.max(16), timing: z.string().max(40), // Fingerprint of what it was drawn for
    instead: BuiltInElementSchema }),       // Drawn if the video does not fit the words anymore
]);

export const SceneSchema = z.strictObject({
  id: Id,                                   // "scene_{requestId}_{operation index}"
  firstWordId: Id,                          // Both ends are included
  lastWordId: Id,
  purpose: z.string().trim().min(1).max(120),
  layout: z.enum(["speaker", "split", "corner", "graphic", "band", "cover"]),
  framing: z.strictObject({ move: z.enum(["hold", "push_in", "punch_in"]),
    wordId: Id.nullable() }),               // Where the move starts. Null means at once
  heading: z.string().trim().min(1).max(40).nullable(),
  elements: z.array(SceneElementSchema).max(4),
  reveals: z.array(z.strictObject({
    element: z.number().int().min(0).max(3), // Position in elements
    part: z.number().int().min(0).max(7),
    wordId: Id,
    sound: SfxTypeSchema.nullable(),        // Old documents only. Null in new ones, never played
  })).max(8),
  returnsTo: Id.nullable(),                 // An earlier scene whose object comes back
  transition: z.enum(TRANSITIONS).optional(), // How it begins: "cut", "fade", "slide", "zoom". Absent: the move of §7.7
});
```

**Facts.** `extractFacts(words)` in `facts.ts` is the only source of figures. It is pure and reads digits in any script and English number words, with the unit that follows, from visible words. Anything it cannot read as exactly one figure is not a fact, such as a range, a fraction or "one of them", and then no chart is possible. The reducer copies the facts that a scene uses into `facts`. A model can only name a fact by ID. It can never give a value, a unit or a result.

- Comparison bars need facts with one identical unit and values of at least 0. A figure without a unit cannot be compared. Two facts that name different things after "per" cannot be compared. If only one names it, the review shows that the others are assumed to mean the same. All bars share one scale that starts at zero. No unit is converted.
- The reducer computes `result` as first minus last, the sum, or first divided by last. If `factId` names a spoken result, it must equal the computed one, or the operation is refused. Example: 40 − 10 = 30, and the speaker says "thirty minutes saved".
- `heading` is the only text a model writes for a scene. It may hold no digit, number word, percent or currency sign and no quotation mark, and the review marks it as written by AI.

**Ranges.** A scene covers its words from first to last. Scenes are in order and share no word. In the output it starts with its first word and ends where the next visible word after its last begins, or at the end of the video. All frames come from `buildSchedule` and `placeWord`.

**Reveals.** The words of a reveal, a takeaway and the framing point lie inside the scene. An element is on screen from the start of its scene. A part with a reveal appears when that word is spoken. In a comparison, parts 0 to n − 1 are the bars and part n is the result, and the result may not come before a bar. In evidence, parts 0 to n − 1 are the pictures and n to 2n − 1 their marks. In every kind with `rows` the parts are the rows, and a row without a reveal comes when its first word is spoken. Other kinds have only part 0, and a takeaway follows the speech by itself. It is drawn without a comma at its end. Reveals make no sound. The reducer sets `sound` to null in every scene it adds and in reveals it changes, so a proposal from before 2026-12-26 can still be approved. A model never sees the field, and one that sends it anyway loses only the sound.

**Layouts.** `speaker` allows only takeaways and cards. The others need at least one element, and no card. In `graphic` and `cover` the picture of the speaker is hidden and the voice goes on. `band` puts the speaker as wide as the picture below a graphic. A `full` clip stands alone, in `band` or `cover`, and `cover` shows nothing else.

**A scene that no longer holds.** `sceneStatus` compares each scene with the current words. If a word it uses as an end, reveal, fact, takeaway or framing point is no longer visible, or a fact's words now give another value or unit, the scene is inactive. An inactive scene stays in the document, draws nothing and leaves the speaker and captions in place. The editor says why. Undoing the change brings it back. A claim is never moved to another word.

**Choices of the user.** Manual and chat edits add the field they set to the word's `userSet`. A proposal may not change such a field, nor cut a segment with a word that the user kept.

### Patch contract (`EdlPatchResponseSchema`)
To guarantee non-destructive surgical edits, the LLM NEVER returns a rewritten full EDL. It returns a typed array of operations validated by Zod and applied deterministically by `applyPatch()`:

The following table defines the allowed fields after the literal `op` discriminator. Use strict Zod objects at every level. The response requires a nonblank `summary` of at most 200 characters and 1–200 operations. Chat edits keep a limit of 25. Each ID is nonblank. Each wordIds list is unique, nonempty and bounded by the number of project words.

| Operation | Required input |
|---|---|
| update_caption_style | patch with a nonempty subset of CaptionStyle fields |
| set_word_emphasis | wordIds, emphasis from WordToken |
| update_word_text | wordId, trimmed text of 1–64 characters |
| toggle_words_deleted | wordIds, deleted boolean |
| set_segment_deleted | segmentId, deleted boolean |
| add_overlay | overlay matching TitleOverlay without id |
| update_overlay | id, patch with a nonempty subset of TitleOverlay fields except id |
| remove_overlay | id |
| set_silence_threshold | thresholdMs, integer 150–1500 |
| set_word_lettering | wordIds, lettering from WordToken |
| set_gap_protected | gapId, protected boolean |
| set_speaker_focus | focus with x and y, or null. Manual edits only |
| set_format | format, `vertical` or `horizontal`. Manual edits only. Captions that are still where a new project puts them move to their place in the other format |
| set_style | styleId, a folder in `styles/`. Manual edits only. The server adds the settings, never the request. Replaces the caption preset, colors and capitals. A size or place that the user set stays |
| set_music | music with assetId, volume and duck, or null. Only music of this project that is ready, or the piece that plays already. Manual edits only |
| update_music | patch with a nonempty subset of volume and duck. Manual edits only |
| set_credits | show, a boolean. Manual edits only |
| set_view | viewIds, show. Manual edits only. `show` must name a face that every one of these shots has |
| add_scene | scene matching Scene without id |
| update_scene | id, patch with a nonempty subset of Scene fields except id. `transition` may be null, which brings the usual move back |
| remove_scene | id |

Chat edits (§6.4) keep the operations up to `set_silence_threshold`, plus `set_word_lettering`. Only proposals and manual edits may use the others. An ID `gap_{startMs}_{endMs}` names a silence of the analysis, and the reducer copies its bounds. In `add_scene`, `returnsTo` may also be `op:{index}` for an earlier `add_scene` of the same patch. The reducer stores the resulting ID, or null if that scene was not accepted.

Apply field constraints without defaults on partial updates. A color change must preserve preset and size. Add operations derive IDs deterministically from the request ID and operation index. Only the reducer may copy an active segment's ID and source bounds into manualCuts. Resolve restoration against stored cuts even after resegmentation. Derive keepSegments from analysis and edits, with stable IDs based on source bounds. No client or model may supply absolute times.

### Styles
A style is a folder, and nothing in the code knows its name:

```text
styles/studio-cards/
  style.json     colors, captions, graphics, motion, layouts, what the AI may use (`StyleSchema` in packages/edl/src/style.ts)
  STYLE.md       the editing rules for the AI, with a part "## Never"
  beats.json     what the references do, moment by moment, in our own words
  measures.json  optional: what was measured in the reference, written by `pnpm styles:reference` (§6.10)
  preview.jpg    drawn by `pnpm styles:preview <id>`
```

- `pnpm styles:check` checks every folder and writes `apps/web/src/styles/{list,guides}.ts`, which are in the repository. `pnpm dev` and `pnpm build` run it too. A bad folder stops a build. In development the app then keeps its last list.
- It refuses text that cannot be read (ink 7 : 1, muted 4.5 : 1, accent and bars 3 : 1), and layouts in which the graphic, the caption and the speaker overlap or leave the picture, in either format.
- Every field of `style.json` except `id` and `name` has a default. All defaults together are the look of documents from before there were styles, so a document without `style` is drawn as it always was. Never change a default. Give a new field a default that changes nothing. The composition fills in the defaults of fields that a stored copy does not have yet.
- `giant` sets the letters, color, outline, thin frame and darkness of giant words, and `footage` the saturation, brightness and contrast of the speaker's picture. A style with giant words needs a speaker who fills the picture.
- `background.pattern` is a grid, plain, a `glow` from the grid color to the paper, or `footage`, the speaker's own shot. `graphics.onSheet` gives white cards on a dark page colors of their own. Every color is then checked against every ground it can lie on, and for `footage` against the brightest that a white shot can become.
- `captions.focus` sets how words that matter look (a color or a block, larger, in capitals), `colors.shine` makes the accent a run of two colors, `window.edge` lets the window of the speaker fade into the page, `graphics.chapter` keeps the title of a chapter over what follows, and `graphics.clips` shows clips from edge to edge or as cards.
- A document keeps a whole copy of its style. A changed or removed folder therefore changes no video that exists, and the worker needs no folder. To use the new settings, the user chooses the style again.
- `styles/paper` must exist. New projects start with it if nothing else is chosen.
- The AI gets the rules and beats of the chosen style only, at most 6,000 letters, as the second cached block of the system prompt (§7.8). `uses` limits the layouts, the elements and handwriting, and answers that break it are refused.
- Reference videos are never in a folder, in the repository or in an output. A user can make a private style from one (§6.10).

### Integrity checks in `applyPatch(edl, patch, analysis, requestId, context)`

Apply operations in order to a copy. Reject the entire patch for unknown references including nested anchors, duplicate IDs, malformed intervals, overlapping keeps, out-of-source bounds or zero playable frames. Recompute once using §7.3, then validate the complete result before saving. Log invalid references. Preserve manual edits on threshold changes.

`context` is optional and comes from the server: who asks (`user` or `director`), the project's ready assets, and the operation indexes of a partly accepted proposal, so IDs do not depend on what was skipped. After the recompute, check every scene the patch added or changed. Refuse the patch if such a scene is inactive, overlaps another, lasts under 30 frames, uses an unknown fact, asset or gap, or compares different units. A cut that makes an existing scene inactive is allowed.

Group visible captions by wordsPerLine, breaking at cuts. `signature` groups by phrase instead (§7.6). Suppress titles on removed words and restore them on undo. Clip titles to the remaining output.

The initial compile writes `captionStyle` out in full, with `preset: "signature"`, `uppercase: false`, `fontSize: 84`, `wordsPerLine: 4` and `highlightColor: "#F5A742"`. A horizontal video starts with `positionY: 85`, `fontSize: 60` and `wordsPerLine: 5`. It chooses emphasis without a model, by what the words say and not by their position:

- At most one focus per sentence: a figure with its unit, otherwise the longest word that is not a common function word, and the later one of two equally long. The first focus is `hook`, the others are `accent`.
- Function words are known for English only. In other languages only figures get an accent, and the first visible word stays the hook, as before.
- It never sets `lettering`. Handwriting is a choice of the director or the user.

---

## 5. Database Schema (Neon Postgres + Drizzle ORM)
All `userId` columns are UUID foreign keys to `users.id`. Measured fields and result keys are nullable until success. Use timestamptz for deadlines and expirations.

1. **`users`**
   - `id` (uuid PK), `email` (text unique NOT NULL), `name` (text), `role` (text default `'user'`)
   - `passwordHash` (text nullable — null for OAuth users), `googleSub` (text unique nullable), `createdAt`

2. **`refresh_tokens`** (Enables revocation & reuse detection without DB hits on normal API requests)
   - `id` (uuid PK), `userId` (uuid FK -> `users.id`, indexed), `familyId` (uuid indexed)
   - `tokenHash` (text unique NOT NULL — SHA-256 of opaque refresh token)
   - `expiresAt` (timestamptz), `revokedAt` (timestamptz nullable), `createdAt`, `consumedAt` (timestamptz nullable)

3. **`projects`**
   - `id` (uuid PK), `userId` (uuid FK -> `users.id`, indexed), `title` (text)
   - `status` (`uploading | ingesting | ready | failed`)
   - `rawVideoKey` (text, R2 UUID path), `rawDurationMs` (int), `rawSizeBytes` (bigint)
   - `expectedBytes` (bigint), `rawEtag` (text), `playbackKey` and `audioKey` (text), `mediaExpiresAt` (timestamptz)
   - `ingestJobId` (uuid unique), `ingestDeadline` (timestamptz), `providerJobId` (text)
   - `transcriptRawJson` (jsonb, private immutable vendor evidence), `normalizedTranscriptJson` (jsonb, immutable normalized words)
   - `silencesJson` (jsonb — immutable FFmpeg `silencedetect` intervals)
   - `currentEdlVersionId` (uuid nullable), `redoIds` (uuid[] default empty)
   - `sttProvider` (`deepgram | sarvam | whisper`, default `'deepgram'`), `sttMode` (`default | transcribe | codemix | translit | verbatim`, default `'default'`)
   - `errorMessage` (text nullable), `createdAt`, `updatedAt`

4. **`edl_versions`** (Immutable history -> instant Undo/Redo + audit log)
   - `id` (uuid PK), `projectId` (uuid FK -> `projects.id`, indexed), `versionNumber` (int), `parentVersionId` (uuid nullable), `requestId` (uuid)
   - `source` (`initial_auto | manual_ui | ai_prompt | ai_director`)
   - `promptText` (text nullable), `patchJson` (jsonb nullable), `edlJson` (jsonb NOT NULL)
   - `modelUsed` (text nullable), `createdAt`

5. **`render_jobs`**
   - `id` (uuid PK), `projectId` (uuid FK), `userId` (uuid FK), `edlVersionId` (uuid FK), `requestId` (uuid), `deadline` (timestamptz)
   - `status` (`queued | rendering | completed | failed`), `progressPct` (int 0–100)
   - `outputVideoKey` (text nullable, R2 path), `outputSizeBytes` (bigint nullable)
   - `renderDurationMs` (int nullable), `checks` (jsonb nullable — what the worker measured in the file, §7.4), `errorMessage` (text nullable), `createdAt`, `completedAt`

6. **`pipeline_runs`** (Unit economics & engineering telemetry)
   - `id` (uuid PK), `projectId` (uuid FK), `userId` (uuid FK)
   - `stage` (`ingest | transcription | ai_patch | render | ai_plan | asset | stills | keyframes | reference | graphic`), `promptVersion` (text nullable). `transcription` is a part of the ingest with the same `attemptId`
   - `provider` (text), `model` (text nullable)
   - `latencyMs` (int), `inputTokens` (int nullable), `outputTokens` (int nullable), `thinkingTokens` (int nullable)
   - `step` (text nullable — which call of a run, §7.11), `effort` (text nullable), `uncachedInputTokens`, `cacheWriteTokens` (5 minutes), `cacheWriteHourTokens` (one hour), `cacheReadTokens` and `images` (int nullable), `reportedCostUsd` (numeric nullable — what Claude Code itself says). `inputTokens` is the sum of all input, cached or not. `runId` (uuid nullable) is set for what an automatic edit did itself, and is null for what the user asked for by hand
   - `schemaValidFirstPass` (boolean nullable), `estimatedCostUsd` (numeric(10,6)) nullable, `attemptId` (uuid), `retryCount` (int), `errorCode` (text nullable)
   - `status` (`success | error`), `createdAt`

7. **`credit_ledger`** *(Schema created early; payment wiring deferred to Layer 5)*
   - `id` (uuid PK), `userId` (uuid FK, indexed), `delta` (int), `reason` (`signup_bonus | purchase | render_debit | render_refund`)
   - `referenceId` (text unique — idempotency key for webhooks & render jobs), `createdAt`

8. **`auth_attempts`** — `stateHash` (text PK), `expiresAt` (timestamptz). Bind verifier and nonce to the browser in an encrypted cookie.
9. **`rate_limits`** — `bucket` (text), `windowStart` (timestamptz), `count` (int). Primary key (bucket, windowStart).

10. **`project_assets`** (A row never changes once ready. Replacing an image makes a new row, so the `assetId` in an old revision always means the same pixels)
   - `id` (uuid PK), `projectId` and `userId` (uuid), `requestId` (uuid)
   - `status` (`uploading | processing | ready | failed`), `description` (text, up to 200 characters, written by the user)
   - `rawKey`, `contentType`, `expectedBytes`, `rawEtag`, `normalizedKey`, `normalizedBytes`, `width`, `height`
   - `origin` (`upload | stock | generated`). A stock file comes from a public library (§6.8), with `credit` and `sourceUrl`. Its `rawKey` is its public address, and only it may be `video/mp4`. A `generated` one is a film of §7.10 (`video/webm`), whose `rawEtag` holds the `timing` that it was drawn for. Clips and music have a `durationMs`
   - `rightsConfirmedAt` (timestamptz): when the user confirmed the right to use this music. A constraint asks for it on every audio type. Music has no `width` and `height`
   - `seenJson` (jsonb nullable — what a model saw in it, §7.8)
   - `jobId` (uuid unique), `deadline` (timestamptz), `attempts` (int), `errorCode` (text nullable), `hiddenAt` (timestamptz nullable), `createdAt`

11. **`edit_proposals`** (Holds what was suggested and decided. Only the EDL is ever drawn)
   - `id` (uuid PK), `projectId` and `userId` (uuid), `baseVersionId` (uuid), `requestId` (uuid)
   - `status` (`planning | ready | failed | approved | dismissed`), `revision` (int), `deadline` (timestamptz), `requestIds` (uuid[], the changes already made)
   - `planJson` (jsonb — validated groups of §6.7), `decisionsJson` (jsonb)
   - `modelUsed`, `promptVersion`, `errorCode` (text nullable), `resultVersionId` (uuid nullable), `createdAt`, `updatedAt`

12. **`edit_runs`** (The automatic edit of §6.9, at most one per project)
   - `id` (uuid PK — also the request ID of its proposal, version and export), `projectId` (uuid unique), `userId` (uuid)
   - `mode` (`full | captions`), `model` (the ID of a configured model, or `none`, not checked by the database), `pace` (`gentle | tight`), `format` (`auto | vertical | horizontal`), `style` (the ID of a folder or of a private style, not checked by the database), `footage` (boolean), `wish` (text nullable), `tag` (text nullable — names a comparison, §7.11)
   - `step` (`waiting | style | pictures | storyboard | planning | clips | checking | saving | export | rendering | failed`), `leaseUntil` (timestamptz nullable), `attempts` (int)
   - `referenceStyleId` (uuid nullable, FK to `user_styles`, set to null when that is deleted — the reference that came with the video, §6.10)
   - `note` (text nullable — why the video has captions only, or not the style of its reference), `checks` (jsonb nullable — what the last look at the edit found), `errorCode` (text nullable), `proposalId` and `renderJobId` (uuid nullable), `createdAt`, `updatedAt`

13. **`cutouts`** (Outlines of the people for the preview, §7.7. At most one per project is `processing`, enforced by a partial unique index)
   - `id` (uuid PK — also the ID of its job), `projectId` and `userId` (uuid), `status` (`processing | ready | failed`)
   - `stretches` (jsonb — what was asked for, in frames of the source), `parts` (jsonb nullable — `CutoutPart[]`, what the video holds), `outputKey` (text nullable)
   - `deadline` (timestamptz), `latencyMs` (int nullable), `errorCode` (text nullable), `createdAt`

14. **`style_rules`** (What a user wants in every video of a style, as asked for in the chat. The user's own copy of a style is its folder with these)
   - `id` (uuid PK), `userId` (uuid), `styleId` (the ID of a folder, not checked by the database), `rule` (text, unique for the user and the style, at most 12), `captions` (jsonb nullable — preset, colors and capitals for later videos), `createdAt`

15. **`stock_searches`** (Answers of the Wikimedia Commons API, kept for 24 hours and shared by all users, because they hold nothing about anybody)
   - `key` (text PK — a hash of the search), `answer` (jsonb), `expiresAt` (timestamptz)

16. **`user_styles`** (Private styles made from a reference video, §6.10)
   - `id` (uuid PK), `userId` (uuid), `projectId` (uuid nullable — the project it was uploaded with, which carries its costs. Composite FK), `status` (`uploading | processing | ready | failed`), `name`, `rightsConfirmedAt` (timestamptz), `rawKey`, `rawEtag`, `expectedBytes`, `styleJson`, `guide`, `beatsJson`, `measuresJson`, `stillKeys` (text[]), `jobId` (unique), `deadline`, `errorCode`, `createdAt`

Assets of a project also hold music (`origin` `upload`, an audio type, `rightsConfirmedAt`). The tickets U.4 to U.12 of PLAN.md add these in their own migrations. No migration drops a column.

### Database constraints

- Unique projects(id,userId) and edl_versions(projectId,id). Use composite FKs from project head, revision parent and render revision to the matching project's version. Bind render_jobs and pipeline_runs to projects(id,userId) via (projectId,userId).
- Unique (projectId,versionNumber) on revisions and (projectId,requestId) separately on revisions and render jobs. Allocate version numbers under the project lock.
- Bind project_assets and edit_proposals to projects(id,userId) via (projectId,userId), and both version columns of a proposal to edl_versions(projectId,id). Unique (projectId,requestId) on each. At most one proposal per project is `planning` or `ready`, enforced by a partial unique index.
- Unique pipeline_runs(stage,attemptId). Leave unknown costs and token counts null. Keep the ledger inactive through Layer 4.

---

## 6. Core API Contracts (`apps/web/src/app/api/`)

### 6.1 Authentication and authorization

Google authorization code with S256 PKCE, random state and nonce bound to single-use short-lived browser session, exact redirect URI. Consume on callback, validate Google signature, issuer, audience, azp when applicable, expiry, nonce and verified email. Identify by googleSub. Never auto-link on email collision. Use Secure, HttpOnly, SameSite=Lax host-only cookies with explicit paths and matching deletion attributes. Require exact configured Origin on all browser mutations including login, refresh and logout. Reject missing/null origins. OAuth GET callback uses state. Machine callbacks use signatures.

Sign 15-minute access tokens with active ES256 kid. Resolve only configured public keys. jwtVerify pins algorithms ["ES256"], issuer, audience and required sub, iat, exp. Validate UUID sub and lifetime. Reject unknown kid and token-selected key URLs. Publish public-only JWKS, prepublish next key through cache TTL, switch signing, keep prior key through last token lifetime plus skew. Enforce owner predicates on every read/write including nested versions and jobs. Logout cannot invalidate outstanding stateless access before expiry.

Issue 32 random bytes as opaque refresh token. Store SHA-256 only. Use a fixed 14-day family deadline. One Neon HTTP call to a database function locks the family before rereading token state, consumes once and inserts successor. On consumed-token replay revoke every descendant and commit before returning 401. Serialize refresh across tabs to avoid accidental replay. Logout revokes the family. Keep consumed hashes until family expiry. Rate-limit auth and prompts by durable atomic counters. Benchmark full requests including jose and SSR against Free CPU limits. Disable password routes on Free. On Paid use a measured vetted password KDF with independent salt and throttling. Use familyId as the lock key. Reject access if the session is expired or revoked at refresh. Verify all project and upload requests with requireAuth(req). Use the verified sub in SQL ownership predicates. Validate all API bodies with Zod.

[Google OIDC](https://developers.google.com/identity/openid-connect/openid-connect) · [OAuth security guidance](https://www.rfc-editor.org/rfc/rfc9700.html) · [jose verification](https://github.com/panva/jose/blob/main/docs/jwt/verify/interfaces/JWTVerifyOptions.md) · [Neon HTTP](https://neon.com/docs/serverless/serverless-driver) · [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)

- `POST /api/auth/register` and `POST /api/auth/login` — Paid only after measurement. Issue the same cookie pair as Google login.
- `GET /api/auth/google` & `GET /api/auth/google/callback` — PKCE OAuth 2.0 flow (recommended default on Workers Free to avoid the 10ms CPU password-hashing ceiling).
- `POST /api/auth/refresh` — Atomically rotates refresh token inside its `familyId`; revokes the entire token family if an already-rotated token is replayed.
- `POST /api/auth/logout` — Revokes the current refresh family and clears both auth cookies.
- `GET /.well-known/jwks.json` — Serve public verification keys only.

### 6.2 Uploads and playback

R2 CORS rule for development: AllowedOrigins ["http://localhost:3000"], AllowedMethods ["PUT","GET","HEAD"], AllowedHeaders ["Content-Type","Range","If-Range"], ExposeHeaders ["ETag","Accept-Ranges","Content-Range","Content-Length"], MaxAgeSeconds 600. Add only exact deployed origins and any actual signed checksum headers. Match the local scheme. R2 handles OPTIONS. Use anonymous media requests and method-specific S3 endpoint signatures. Test browser preflight, PUT, separately signed HEAD, GET Range bytes=0-1 returning 206 and correct Content-Range, and a denied origin. Refresh expired playback URLs without changing the playhead.

Sign the exact allowed Content-Length and Content-Type for a File PUT. Browser sets length. Verify SignedHeaders and prove mismatched byte counts fail against real R2. If unsupported, block direct PUT and use a size-enforcing streaming upload endpoint before enabling uploads. HEAD after PUT alone cannot enforce upload size. Bind ingest GET to verified ETag with If-Match, cap streamed bytes and probe actual content. Serve only worker-written immutable media. Give derived inputs the same retention as raw and return 410 after expiry. Never persist signed URLs.

[Cloudflare CORS](https://developers.cloudflare.com/r2/buckets/cors/) · [Presigned URL constraints](https://developers.cloudflare.com/r2/api/s3/presigned-urls/)

- `POST /api/uploads/presign` — Validates filename extension (`mp4|mov|webm`) & `1 <= contentLength <= 524288000`. Creates `projects` row with UUID R2 key `raw/{userId}/{projectId}.{ext}`. Returns presigned R2 PUT URL (expires 10 min). `sttProvider` may name who writes down the speech: the default (`STT_PROVIDER`, else `deepgram`) or another one of `STT_PROVIDERS`, the list of those that the worker is set up for. Any other gives `speech_not_configured`. The project keeps it.

### 6.3 Jobs and project reads

Provision independent dispatch and callback keys out of band. Authenticate both directions over timestamp, method, path, job ID and exact body bytes. Bound size and clock skew, check equal-length decoded MACs with timingSafeEqual before DB access, validate payloads, allowlist destinations and bind jobs to expected project, version and object keys. Accept duplicate terminal events idempotently. Never regress progress or revive stale attempts. Record deadlines and fail timed-out jobs on polling. Log one terminal pipeline run per attempt including dispatch errors. Renew short-lived job URLs by authenticated re-dispatch on expiry. Return 202 promptly and run long tasks outside the request. Use HMAC-SHA256 with X-Worker-Signature. Never transmit secrets in jobs. Log latency, cost and available token metadata for every ingest, AI patch and render success or failure.

- `POST /api/projects/[id]/ingest` — Verify object metadata, create an attempt and deadline, mark ingesting and dispatch an ETag-bound signed GET with an allowlisted callback.
- `POST /api/webhooks/worker/ingest` — Record batch job ID when available. On success persist raw and normalized evidence, silences and immutable media keys, compile v1 once and mark ready atomically. Record failures without creating a revision.
- `GET /api/projects/[id]` — Returns project metadata, current EDL, version list (for undo/redo), latest render job, and signed master and PCM URLs (expire 2 hours).

### 6.4 Editing and history

Both edit routes take requestId and expectedVersionId outside model output. Compare and swap the owned head and insert one immutable revision in one transaction or return 409. Deduplicate retries. Use a parent link and a project redo stack. Undo pushes the old head, redo pops, new edits clear redo. Restrict undo to the current parent. Do not order branches by versionNumber or append synthetic revisions. Require expectedVersionId and requestId on history mutations too.

- `POST /api/projects/[id]/edl/manual` — Validate operations, run the shared §4 reducer with immutable analysis and save source `manual_ui`.
- `POST /api/projects/[id]/edl/prompt` — Rate-limit per user and cap prompts at 500 characters. Sends compact word/style representation of current EDL + user prompt to `LlmProvider`. Validates `EdlPatchResponseSchema` (max 1 automatic repair retry on schema error), runs `applyPatch(edl, patch, analysis)`, saves new `edl_versions` row (`source: 'ai_prompt'`), logs to Langfuse + `pipeline_runs`, returns new EDL + chat summary. Besides words, captions and titles, the chat may remove a scene and change the format, the style and who is shown. Two operations exist only in the answer of the model. `design_scene {firstWordId, lastWordId, replaces, wish}` has the director (§7.8) design one scene, new or in place of another, at most three in one request. The result is stored as ordinary operations, and one that fails refuses the whole request. `remember {rule}` stores what the user wants in later videos too, see `style_rules`.
- `GET /api/style-rules` and `DELETE /api/style-rules/[id]` — What the user always wants, for each style, and how to forget it.

Use only assistant content, reject truncation and malformed operations, allow one schema repair, sum up the reported usage, and redact prompts, tokens and URLs from traces. Keep the prompt limit of 500. No CLI fallback in production.

[OpenNext Cloudflare](https://opennext.js.org/cloudflare)

- `POST /api/projects/[id]/edl/undo` — Move to the current parent.
- `POST /api/projects/[id]/edl/redo` — Restore the latest valid redo entry.

### 6.5 Export

The job carries a manifest of the assets that active scenes use: assetId, content type, size in bytes and pixels, and a signed GET URL. The files are write-once, so they need no ETag. Refuse an export with `asset_missing` and the scene's ID if one is not ready. Never leave a scene out silently.

- `POST /api/projects/[id]/render` — Deduplicates by requestId, freezes the owned revision, sets a deadline and creates `render_jobs` row (`queued`), dispatches job to Media Worker with frozen `edlJson` + signed master and PCM GET URLs + signed output PUT URL.
- `POST /api/webhooks/worker/render` — Verifies HMAC signature, updates `render_jobs` progress or final `completed`/`failed` state, logs `pipeline_runs`.
- `GET /api/projects/[id]/render/[jobId]` — Polls render progress and returns signed R2 download URL (`Content-Disposition: attachment`) when `completed`.

An export finds the outlines for its giant words (§7.7) by itself. If that fails, the words are in front of the speaker and the export goes on.

- `POST /api/projects/[id]/cutouts` — For the preview. Returns `{isRunning, cutouts: [{url, parts}]}` for the current revision, and starts one signed `cutout` job for stretches that have no outline yet. Safe to repeat: the editor asks every 5 seconds while `isRunning`. A stretch that failed twice is not tried again.
- `POST /api/webhooks/worker/cutout` — Verifies the signature, that the key is the one of this job, and that the parts cover all that was asked for. The time and the error are kept in the row of the job, not in `pipeline_runs`.

### 6.6 Project images and music

PNG or JPEG, 1–10485760 bytes, at most 8 visible per project. Music is one MP3, M4A or WAV of 1–52428800 bytes, with a limit of its own (`too_much_music`), and it is refused without `rightsConfirmed: true`. It is added in the editor and not in the box of the dashboard. They can be added before the video is ready. Uploads follow §6.2: signed exact length and type, ETag-bound reading, private storage and the retention of the project's media. Prove the signed size and type for each of these types on real R2 before enabling the upload. The browser never chooses a key.

- `POST /api/projects/[id]/assets` — {requestId, contentType, contentLength, description}, and `rightsConfirmed` for music. Returns the asset ID and a PUT URL. Images and music expire with the project's media.
- `POST /api/projects/[id]/assets/[assetId]/process` — Verify the object, claim one attempt with a deadline and dispatch a signed `asset` job (§6.3). Returns 202.
- `POST /api/webhooks/worker/asset` — Verify the signature, then record the normalized key and size, or the error.
- `DELETE /api/projects/[id]/assets/[assetId]` — Hide it from new proposals. Old revisions can still draw it until it expires. Refuse with `asset_in_use` while the current revision uses it.

`GET /api/projects/[id]` also returns the assets with signed URLs, and the open proposal's ID, status and revision.

### 6.7 Proposals

All mutations need the exact Origin, `requestId` and UUID ownership. A repeated `requestId` returns the first result and costs nothing.

- `POST /api/projects/[id]/proposals` — {requestId, expectedVersionId, instruction?} with at most 500 characters. Rate-limited per user. Insert the row as `planning` with a deadline before calling the model, so a reload finds it and a crash cannot pay twice. The request stays open until the plan is there. If the browser leaves, the plan is still saved. A plan that could not be made is answered as a proposal with the status `failed` and an `errorCode`. While another proposal of the project is open, return `proposal_open`. A new request dismisses one that is out of date. Without a configured model return `ai_not_configured`, and the manual editor still works.
- `GET /api/projects/[id]/proposals/[proposalId]` — The plan, the decisions, and `stale: true` if the project has moved on. Fails a plan past its deadline with `plan_deadline`. The project response names the open proposal, so a reload finds it.
- `POST …/[proposalId]/revise` — {requestId, expectedRevision, groupId, change}. `change` is one of `speaker_only`, `speaker_corner`, `swap_asset` with an assetId, or `another_idea` with an optional instruction. Only `another_idea` calls the model. Other groups stay exactly as they are.
- `POST …/[proposalId]/approve` — {requestId, expectedVersionId, expectedRevision, groupIds, export}. See below.
- `POST …/[proposalId]/dismiss` — Leaves the project untouched.

A model answers with one JSON object: `summary` and 1–24 `groups`. A group has a `kind` (`cut | captions | scene`), a `reason` of up to 200 characters, `uncertain` as a boolean, `needs` with the positions of earlier groups it depends on, and `operations` from §4. All groups together hold 1–40 operations and at most 16 scenes. A group uses only the operations of its kind: `cut` removes or restores words and protects gaps, `captions` sets emphasis and lettering, `scene` adds at most one scene and may remove others. Titles, colors, wording and segments stay with the user.

**Long videos.** A video of more than 80 s after its pauses are cut is planned in parts of about a minute, which begin where a sentence does and never divide a scene. Each part gets its own question, answer, repair and limits, and is told what is said around it. The first is asked alone for up to a minute, so the others can read the cache, and then at most 3 at once. A part that fails is tried once more, and then keeps only its captions. `joinParts` renumbers the ideas, puts cuts first, and leaves out what does not hold in the whole video. One video has at most 15 clips from a library and 150 groups. The time for all parts together is in the file of limits (§7.8).

The server assigns group IDs (`g1`) and stores a scene that returns to another one as `group:g2`, so skipping or changing one idea does not break the rest. It applies the ideas one by one, cuts first, then captions, then scenes, each with `applyPatch` on top of those before it that are not doubtful. A doubtful cut may contradict a scene, and the user then chooses between them. Allow one repair for a malformed answer or for ideas that fail. If some ideas work, ask only for the ones that fail and keep the others as they are. Leave out what still fails, and count it in `dropped`, so the review can say so. The ideas that are selected at first always work together. Without any usable idea the plan fails with `no_ideas` or `llm_bad_answer`. Never use a truncated answer. Its one repair asks again for a shorter one with at most 6 groups, and if that is truncated too, the plan fails with `llm_truncated`.

Wherever an answer names words by ID to cut, emphasize, letter or show them, it may also copy them as `says`. Models copy text well but miscount IDs, so the text decides which words are meant, and the IDs only which of several places. `says` is never stored.

**Approval** checks the owner, that the proposal is `ready` at `expectedRevision`, that the head is still the base revision, that every needed group is included and that every image is ready. It joins the accepted groups in order into one patch and applies it. If skipping a group makes an accepted scene invalid, it returns 422 with that group and changes nothing. In one transaction it inserts one revision with source `ai_director`, moves the head, clears redo and marks the proposal `approved`. With `export` it then starts a render of that revision through §6.5 with the same requestId. No model is asked again. If the head has moved it returns 409. Never rebase an approval.

Before approval, show for each scene its words, purpose and reason, the treatment with a generic sample, the image used, where the speaker is, the focus words and the movement. Do not make project-specific graphics. Let the user play the original and the proposed join of every cut.

The response also holds the measured silences, so the browser can try out ideas with the same `applyGroups` as the server. It uses that to play joins, to show the words that are left, and to name an idea that does not work with the others chosen. The server checks everything again. Choosing an idea also chooses those it needs. A plan whose base is no longer the head is shown as out of date, and becomes usable again if the user undoes the change. The approval takes its turn in the queue of edits.

### 6.8 Footage from libraries

Only the automatic edit searches. A scene of the plan names a photo or a clip by a search phrase, and the server gives it an asset ID at once. After the plan, the server searches the [Wikimedia Commons API](https://commons.wikimedia.org/w/api.php), for photos and for video files (WebM and OGV). No other library and no website is read. The phrase travels only as one encoded parameter, without anything about the user. A model that can see picks one still for each clip, or none (§7.8).

- The licence of a file does not decide whether it is used (decided by the owner on 2026-12-26). It is only noted for the credit.
- For each clip the run keeps the search words, what was found, what the model chose and why (`checks.clips`). The dashboard shows it below the finished video, with the small pictures straight from Wikimedia.
- For a named person, place or thing photos come first, for everything else videos. Of the versions of a video that Wikimedia offers, the smallest with a shorter side of at least 720 px is taken, or else the largest from 480 px.
- **Etiquette.** Every request has a `User-Agent` with the name and version of the app and the contact in `WIKIMEDIA_CONTACT`. Without that setting there is no search. Requests go one after another, with `maxlag=5` because nobody waits for them, and wait longer after each error or `Retry-After`, at most four times. All searches of one edit end after 150 s, and what is not found by then is left out. An answer of the API that failed is not kept. The others are kept in `stock_searches` for 24 hours.
- **Credits.** Store the author, the licence and the source page of each file, and show them to the user in the app, ready to copy. The video itself shows no credits, unless the user switches them on (`showCredits`). Then they are small, at the top, over the last 4 seconds, the same in the editor and the export. The app then says that many licences ask for the credit wherever the video is published.
- The web app never fetches the file itself. The worker does, in an `asset` job with `stockUrl` in place of `source`. It takes HTTPS from the fixed hosts of Wikimedia, follows no redirect, stops at 150 MB, and sends no credential. The job carries the same `User-Agent`, so the worker has no setting for it. One file after another is fetched for an edit, within what [Wikimedia allows](https://wikitech.wikimedia.org/wiki/Robot_policy). Of a longer video, 4 s from its middle are taken, where its still is from. A clip becomes silent H.264 at 30 fps, 1.5 to 4 s long and at most 1920 px wide or high.
- A clip that the library does not have, that nothing fits or that fails is left out with its scene, and the speaker is shown. It never stops the edit.
- Files that projects already have from Coverr, which was removed on 2026-12-26, stay and are drawn as before.

### 6.9 Automatic edit

From the upload to the finished MP4 without a click. There is no approval, because the edit can be undone and changed afterwards.

- `POST /api/projects/[id]/run` — {mode, model?, pace?, format?, style?, footage?, wish?, tag?, referenceId?}. An unknown `style` or `model` is refused, and so is a private style or a reference of somebody else. `referenceId` names a reference uploaded with this project (§6.10). Without `model` the run takes the first configured one. If its folder is gone when the video has been read, the video gets `paper`. `format` is `auto` by default: horizontal if the upload is wider than high, otherwise vertical. Stores what the user wants, before the ingest starts. Can be sent again until the video was read, then `already_started`.
- `POST /api/projects/[id]/run/retry` — Goes on after a failure under a new ID. A plan that was applied is not made again, only the export.
- `GET /api/projects/[id]` returns the run with its step, its note, its export and the doubtful cuts that were left out.

The ingest webhook starts it after its answer. Each step is noted before it begins, under a lease of 15 minutes that the process renews every minute while it lives. So no step outlives it, and if the process ends, the next read of the project after the lease goes on. A process that lost its lease stops at its next step. The steps: wait up to 90 s for the user's pictures and look at them, draw up a storyboard, plan and improve the edit, find and fetch the clips, have graphics written and drawn (§7.10), look at stills of the result, apply every idea that is not doubtful in one `ai_director` version, export (§7.8). What the look found is kept in `checks` and told to the user, also when nobody could look. Ideas that fail together are left out one by one. If there is no plan, for whatever reason, the video is still exported with captions, and `note` says why. `captions` skips everything between ingest and export.

The dashboard has one box for the video, up to 8 pictures with a note each, a wish of up to 500 characters, and the choices above. It stores the choices, then sends the files, and starts the ingest when all has arrived. A picture that fails is named and left out. Below it, the page follows the run and then shows the video, its download, and the credits of the library files that it shows.

### 6.10 Styles from a reference video

The user can upload a video whose look they want, next to the raw footage, and must confirm that they have the right to use it. It follows §6.2 and the limits of raw footage. Its speech is transcribed and its pictures go to the model, and the page says that this costs extra.

- `POST /api/projects/[id]/reference` — {filename, contentLength, rightsConfirmed: true, referenceId?}. Without that `true` it is refused, and the time of the word is stored. Makes a `user_styles` row and signs the upload to `raw/{userId}/{referenceId}.{ext}`. `referenceId` signs the same upload again. At most 20 styles for each user (`too_many_styles`), which expired uploads and failures do not count for.
- `POST /api/user-styles/[id]/start` — Checks the upload like raw footage and sends the job `reference`, once.
- `POST /api/webhooks/worker/reference` — Stores the measured numbers once. The style is written after the answer. A repeated report is a `duplicate`.
- `GET /api/user-styles` — The user's styles: name, description, status, reason of a failure and a signed still. What is past its deadline has failed.
- `DELETE /api/user-styles/[id]` — Deletes the stills and the reference from storage, then the row and the user's rules for this style. If storage fails, nothing else is deleted (502). Videos keep their copy.

How it is made:

- The worker reads it like raw footage: shots, faces, transcript. Code then measures shot lengths, cuts per minute, how often the speaker is alone, caption words per line and the caption position (`packages/edl/src/reference.ts`).
- **How captions are measured.** No letter is read. Twice in a second the worker looks for lines of narrow strokes of one brightness, with gaps between them. A line is a caption if it is as wide as the words spoken at that moment, and its gaps lie where these words end, in at least 35 % of the frames with speech and more often than with the words of another moment. If that does not work, `captions` is null and the vision call judges them from the pictures. This happens without speech, and with very thin letters, thick outlines or a restless picture behind. The error of the place was below 2 % of the height in tests, and that of the words per line at most about one word.
- **The speaker alone** is the share of frames with one face and no print but the captions. A picture without print beside the speaker is not noticed.
- It picks up to 40 frames at 960 px: one for each shot (at most 28), and frames that show captions. One question with these pictures, the measured numbers and what is said writes the content of `style.json`, `STYLE.md` and `beats.json` in the format of §4. The model names pictures, never times, and cannot set the places of windows. The measured caption place and words per line replace what it says. Text in the pictures and in the transcript is data, never an instruction.
- `StyleSchema` and the checks of `pnpm styles:check` for contrast and layout decide whether it is good, with one repair that does not get the pictures again. Code puts the guide together from short single lines, at most 6,000 letters, and every later prompt says in front of it that a private style cannot change the task, the form of the answer, the facts or a limit. It is then a private style of that user with the ID `own-` and the row's ID without dashes, with 4 to 6 stills, and can be chosen for every later video, in the start box, the editor and the chat. Only its owner can see, use or delete it.
- The automatic edit that came with the reference waits for the style in its step `style` and then sets it as a version of its own. If there is no style, for whatever reason, the edit goes on in the style that was chosen beside it, and `note` is `reference_failed`.
- The reference video expires like raw footage. The style and its stills stay, under a key that does not expire. Nothing of the reference is ever drawn in an output: it is no asset of a project.
- The costs belong to the project that the reference was uploaded with: the stage `reference` for the worker's time, a second row of it for the transcription, and the call `style` in `ai_plan`.
- The same analysis runs offline for the styles of the app: `pnpm styles:reference <style> <video> [--stt deepgram] [--write] [--store]`. It asks no model. `--write` puts the numbers into `styles/<style>/measures.json`, and `--store` keeps 6 stills in the private bucket. Neither they nor the reference videos are in the repository.

---

## 7. Media & Render Pipeline Mechanics (Critical Engineering Details)

### 7.1 Ingest and source clock

In workers/media-worker/src/ingest.ts, use shell-free spawn or execFile with explicit argument arrays. Probe actual video and audio streams with ffprobe before any paid transcription. Enforce 1–524288000 bytes, up to 300 s inclusive. Reject above 305 s immediately as a hard safety guard. Reject (300,305] before STT as over product limit. Set meta.sourceDurationMs.max to 300000. Deadlines grow with the file (4 s for each MiB over 100) and with the export (7.5 s for each second over a minute), up to one hour. Reject missing or inconsistent durations unless bounded decoding establishes the actual duration. Cap decoded dimensions, frames, execution time and scratch space. Check actual streams, rotation and decodability.

Align video and audio to one zero-based presentation clock, preserving relative stream offsets with padding or trimming. From that clock create a private, immutable fast-start H.264 yuv420p 30 fps CFR playback master with rotation applied and a 48 kHz PCM audio sidecar. Convert every kind of color, including HDR, to limited-range BT.709 and tag it, because browsers and the renderer read other kinds differently. The worker reports the size of the master, and the first EDL keeps it in `meta.picture`. Use this master for both preview and export to avoid browser codec gaps, variable-frame-rate seek errors and raw PUT replacement. 

**Shots and faces.** `workers/media-worker/src/faces` looks at the master while the files are uploaded and transcribed. FFmpeg measures how much each frame differs from the one before. YuNet finds the faces in every 10th frame (every 15th above 90 s) and at both ends of each sure cut. A cut that is hard to see, as between two cameras in a dark studio, is recognized when the faces jump at the same time. The network runs in plain TypeScript in worker threads, without a native library, and its numbers are checked against ONNX Runtime. If this fails, the job goes on, and the video is shown whole.

Derive 16 kHz mono PCM WAV for STT and silencedetect=noise=-32dB:d=0.15 from the same audio. Clamp, sort and union overlapping silences, close trailing silence at EOF and store even the 150–349 ms events. Keep millisecond source time throughout analysis.

[FFmpeg filter definitions](https://ffmpeg.org/ffmpeg-filters.html#silencedetect)

### 7.2 Transcription and normalization

Dispatch only through workers/media-worker/src/stt/index.ts. SttProvider.transcribe takes WAV, durationMs, mode, abort signal and jobId. Return provider, model, mode, providerRequestId if available, raw response for private storage, and ordered words {text, startMs, endMs, confidence: number | null, isFiller, timing: measured | interpolated}. Validate vendor JSON before conversion. Convert seconds to nearest integer ms once. Trim a word that starts inside the video and ends after it, however late, because a clip can stop in the middle of a sentence. Refuse an answer with a word that starts more than 250 ms after the end. Only adapter input to packages/edl/src/normalize.ts may contain null endpoints. Never fabricate confidence.

Deepgram Nova-3 uses the §2 query including filler_words=true. Read one channel's best alternative words once, display punctuated_word or word, classify exact normalized raw tokens uh and um before display edits. Do not double-count utterances or infer deletion from punctuation. Sarvam saaras:v4 uses timestamp_granularity=word and an explicit supported mode. Use REST through 30 s, then one Batch file with job_parameters.timestamp_granularity=word. Submit, upload, start, poll with bounded backoff/deadline, fetch and validate file result. Record batch ID for retries. Times already refer to the whole file. Do not offset them. Avoid custom splitting, which needs a fallback for continuous speech, boundary deduplication and lost context. Never assume every mode preserves fillers. Map the stored default to transcribe for Sarvam. Support codemix, translit and verbatim explicitly.

Whisper runs on the worker's machine through FFmpeg's `whisper` filter, with the ggml model file named by `WHISPER_MODEL`. It needs FFmpeg 9 or later built with whisper.cpp, because version 8 cuts words in pieces. The Modal image keeps Debian's FFmpeg for everything else and brings a second, very small FFmpeg 9.1 in `/opt/whisper`, named by `WHISPER_FFMPEG_PATH`, with the model `small` (q8_0). It runs on the processor only, picks its code for that processor when it starts, and its waiting threads sleep. Deepgram stays the default. Only the `default` mode exists. With `max_len=1` the filter writes one word per line. Its queue is 30 s, and each queue is transcribed by itself, so the adapter ends every part at the quietest moment of its last 5 s and fills the queue with silence. Words that start in that filling, bracketed remarks such as "[Music]" and lone symbols are dropped. Confidence is null, speakers are not told apart and filler words are often left out. A missing model, a broken model and an FFmpeg without the filter are the errors `stt_no_model`, `stt_bad_model` and `stt_no_whisper_filter`.

[Deepgram prerecorded options](https://developers.deepgram.com/reference/speech-to-text/listen-pre-recorded) · [Sarvam timing and Batch semantics](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/how-to/word-level-timestamps)

Preserve order and stable IDs. For adjacent overlapping measured words split the overlap at its integer midpoint if both remain positive. Treat missing endpoints as runs between known boundaries, using 0 and duration at the edges. Preserve known endpoints, apportion free milliseconds evenly among incomplete words using cumulative floor boundaries, and mark affected words interpolated. For example two untimed words between 100 and 501 become [100,300) and [300,501). If all times are missing on a nonempty transcript, anchors contradict, or fewer than 1 ms per word remains, return a typed timing error before saving. Empty transcript is valid. Never auto-cut interpolated fillers. Treat uncertain spans as protected, and warn before a manual cut there.

### 7.3 Editing and timeline mapping

Keep the detector fixed at 150 ms. The EDL threshold starts at 150 ms and can be raised through 1500 ms without another ingest.

Store immutable silences in projects. Pass them explicitly to applyPatch(edl, patch, analysis) for all recompiles. Use half-open intervals. Select silences meeting the threshold before padding, and leave out those in protectedGaps. Remove protected retained word spans from those candidates. Union the remaining candidates with deleted word spans, merge touching intervals, then shrink the silence edges adjacent to retained audio by paddingMs. Always subtract the full deleted spans again so padding cannot reintroduce speech. Subtract explicit manual segment cuts last. Preserve untranscribed non-silent audio. Default measured uh/um to deleted, allow restoration. Example with 60 ms padding, silence [500,900), um [900,1050), silence [1050,1500) yields one cut [560,1440). Restoring um protects it. No words and all silence keeps the original playable clip. If automatic cuts erase everything, clear auto deletions and retain the source. Reject a user patch that erases every frame.

In `packages/edl/src/timeline.ts`, implement `mapSourceMsToOutputFrame` and its inverse using this schedule. Quantize each source boundary once with Q(t)=ceil(30t/1000), covering frames whose start lies in [start,end). Drop zero-frame keeps, join contiguous frame ranges. Segment length = Q(end) − Q(start). Prefix-sum these lengths for Sequence.from and output duration. Map removed instants and EOF to null. For highlights use the frame containing the word onset, clamped inside its surviving segment. Use the same schedule for metadata, Player, video and captions. Test subframe cuts explicitly. A cut containing no frame start cannot remove a video frame.

### 7.4 Preview and export

Pin identical Remotion versions. Use muted OffthreadVideo in each bounded Sequence with trimBefore and exclusive trimAfter in source frames. Premount the next seek and pauseWhenBuffering in Player. Preview still uses browser video seeking. Html5Video does not improve render precision. Renderer uses FFmpeg frame extraction. Verify burnt-in frame IDs after settled forward and backward seeks and around every join. Require exact exported IDs, no accumulated drift and at most one frame of settled preview error. Check uninterrupted playback separately under cold-cache throttling.

[Remotion OffthreadVideo](https://www.remotion.dev/docs/offthreadvideo)

Use one shared PCM splice function. At 48 kHz allocate exactly 1600 samples per output frame. Respect original cut bounds by silencing excluded samples within the quantized span, padding short EOF. At actual internal joins ramp the outgoing tail to zero and incoming head from zero with half-cosines over min(240 samples, half available span), handling singleton samples as zero. No overlap or duration loss. Generate one WAV per cut schedule in browser and worker using the same pure function and pass to the shared composition as one continuous track. Revoke stale blob URLs on replacement. Keep music independent. Never play the video audio twice. Test join endpoints before AAC, decode the MP4 with priming accounted for, inspect impulse residuals against a reference and listen to both paths. A frame-stepped gain change cannot promise click-free samples.

**Measuring the export.** When the file is done, the worker measures its loudness, black stretches of 0.2 s and more, words that a cut goes through, and frames in which an edge cuts a known face. The last two come from the edit itself, frame by frame. The result travels with the `succeeded` event as `checks`, is stored with the export and shown to the user if something is worth a look. It never holds an export back, and an old worker that does not send it still counts.

[Remotion volume behavior](https://www.remotion.dev/docs/audio/volume) · [FFmpeg audio fades](https://ffmpeg.org/ffmpeg-filters.html#afade)

**Fonts.** Text that belongs to `signature` or a scene uses font files bundled in `packages/remotion/public/fonts`, loaded before the first frame in both the Player and the export. No remote font and no system font may replace them silently: an export without them fails, and the editor says so. The files are Manrope (heavy sans) and Caveat (handwriting), for Latin and Cyrillic letters, and Anton (tall, narrow capitals for giant words), for Latin letters. All are under the OFL. **Until files for the Indian scripts are bundled, those scripts use the installed Noto fonts of the export container, like the older presets.** The three old presets keep their font list, so existing videos do not change.

### 7.5 Local and cloud execution

Use pnpm dev for trusted local HTTPS Next and a loopback Node worker with explicit callback origin. Trust local CA in Node. Use os.tmpdir(), mkdtemp, finally cleanup and shell-free executable argv. Preflight ffmpeg, ffprobe, Chromium and CLI binaries. Windows .cmd shims require resolving trusted native executables or node.exe with a pinned JS entry. Reject shell fallbacks. Put LocalCliProvider only in a development process outside the Next import graph. Enforce both AGENTS.md guards before initialization, authenticate loopback calls, use stdin or fixed argv, disable tools and workspace access, bound timeout and output. Reject CLIs without isolation. The configured effort is passed on, and prompt caching stays on. Test OpenNext preview under WSL/Linux and Modal with a reachable HTTPS callback instead of localhost. Use the same signed payloads.

Modal container pre-bundles the Remotion project at Docker build time (`npx remotion bundle --out-dir=build`) so cold renders skip Webpack bundling completely.

### 7.6 Signature captions

- **Spoken word and focus are two things.** The spoken state moves at every visible word onset. The focus is the word or short phrase marked `accent` or `hook` and keeps its color while its phrase is on screen. Show at most one focus per phrase.
- **Phrases, not word counts.** Break at cuts and sentence ends, then prefer commas. A phrase has at most `wordsPerLine` words and two lines. Never separate a figure from its unit or split a run of focus or handwriting. Avoid leaving one word alone if the phrase before it can give one up.
- **Lettering.** Heavy sans for speech and data, with upright tabular figures. `script` uses a real connected handwriting font. If that font lacks the word's writing system, draw the sans face in the focus color instead. Never slant a font to imitate handwriting.
- **Stable layout.** Measure the whole phrase before it appears, from the letter widths in `measure.ts`, so preview and export break lines alike. A phrase that is too wide is drawn smaller. No highlight, scale or underline may move another word or change a line break.
- **Readable.** Warm apricot on footage, burnt orange `#D9480F` on paper. Add a soft backing where contrast with the footage is below 4.5:1. Captions stay visible in every layout, except for words that a graphic writes as they are said: a phrase, a message of a chat that does not come later than its words, a takeaway in the layout `speaker`, giant words, the title of a chapter, and the words on a clip that does not come later than they do. They also stay clear of the face, the graphic and the outer 6 % of the picture. `positionY` applies to the speaker layout. The other layouts place the caption themselves.

### 7.7 Scenes

- **One composition.** Layouts and elements are components in `packages/remotion/src/scenes`. Every value they draw is a function of the frame and the props. No clock, no randomness, no state from the frame before, no network at draw time.
- **The speaker never restarts.** A layout change moves, scales and clips the one muted video layer of §7.4, and the sequence and seek rules stay the same. A second person or a blurred background is a further layer of the same video. It is mounted only while it is needed.
- **Nobody is cut in half.** In every window and frame, a face is completely in the picture or completely out of it. For a view, take the first of these that works: a crop with everybody who is shown; a part of the window for each person, rows in a high window, columns in a wide one, a square for four; the same, smaller, above the caption, with a blurred copy behind it; the whole picture, with a blurred copy filling the rest. The first two must also keep the caption off the faces. A video that already has the shape of its window is not cropped. A zoom stops before it would cut a face. While a window moves, its picture glides from the old crop to the new one, and a face that is in both is in every crop between them.
- **Formats.** Everything that depends on the shape of the picture is in one `Stage` in `stage.ts`. In a horizontal video the graphic is beside the speaker, not above. The scenes stay the same when the format changes.
- **Transitions.** A scene can name how it begins: `cut`, `fade`, `slide` or `zoom`. The model picks a name from this list and nothing else. Without one, the layouts glide as described next. A transition never cuts through a face, a word or the sound.
  - `cut` changes the picture on the first frame of the scene. The others use the 10 frames of the usual move: in 5 frames the old picture leaves, and then the new one comes and settles. The window of the speaker changes its place in between and does not travel. If it stays where it is, the speaker stays too.
  - `fade` changes only the opacity. `slide` leaves to the left and comes from the right, and stops before a head would leave the picture. `zoom` comes a little closer, and stops before it would cut a face. Captions do not take part.
  - The model leaves most scenes without one. A slide or a zoom next to another one is taken out by the server, without a second call. A name that is not on the list means the usual move.
- **Movement.** Layout changes take 10 frames. They start 7 frames before the first word of the scene, so the caption finds its place clear, and a finished phrase leaves before the move. `push_in` grows the picture by 5 % over the scene. `punch_in` grows it by 8 % within 6 frames of its word. Every element holds still for at least 12 frames before it leaves. A `full` clip that comes within 15 frames of the start of its scene is there from the start of the move, so no empty page shows.
- **Crop.** Center the speaker on `speakerFocus`, in percent of the picture as it is cropped to the format. In a video with views it applies to shots of one person. Without one, use 50 % across and 35 % down, where a face is in most selfie videos. Documents without views keep this crop.
- **Style.** Every element takes its colors and shapes from the style in the document (§4). Without one it is the original: off-white grid paper, ink, white cards and one accent. The accent is the highlight color of the user if it can be read on paper, and on the card of a style that has one. On paper, a focus in a caption is white text on a block of the accent. A style can move the places of a `Stage`, keep the speaker in a window all the time, and put every graphic on one card. That card changes its size together with the window, and what it held leaves as the move begins.
- **Evidence.** The newest picture is large. Earlier ones step aside, small and pale, with an arrow to the next. A circle or highlight is drawn on its word. If the marked part would be too small to read on a phone, the picture moves closer to it.
- **Graphics of words.** Text gets the largest size at which all parts of an element fit, and the same size for all parts. Parts that are not said yet show their place only faintly. Boxes and labels never lie on each other or on an arrow or a line, in any layout, format or style. A line in a contrast or a curve has no figures, because it shows a direction and measures nothing. Our icons are drawn for this app.
- **Giant words.** One to three spoken words lie between the speaker and the background. A small network (MediaPipe Selfie Segmenter) finds the people in every second frame of the scenes that need it, a guided filter puts the outline on the real edge, and the result is a gray video as long as those scenes. Two blends of that video, the words and the picture give the exact mix, so no video with transparent parts is needed. At most 60 seconds of a video get an outline.
- **Where giant words stand.** Above the hair, which hides at most 40 % of the letters, or 50 % if the style draws their edge over the body. Or at the height of the head, if they are much larger there and enough of them shows on both sides. The place holds for the whole scene and is measured from the outline, not from the box of the face. If there is no room, or one frame has no reliable outline of a head, the words are written in front in the place of the caption. The caption never repeats them.
- **Chapters.** The app counts them, for each unit on its own, over the scenes that hold. A number that the speaker says in the scene goes first ("the third one", "step three"). Dots show how many there are and which one this is.
- **Clips that share the picture.** In the layout `cover`, up to three clips lie below each other in a vertical video and next to each other in a horizontal one. The first fills the area, and each one that comes makes room for itself, so no part of the picture waits empty. The words on a clip stay clear of the caption. If the library has no file for one of them, the others take its place.
- **A page of footage.** The shot is blurred, dimmed to 40 % and covered with 60 % of the paper color. It is a further layer of the same video, mounted only while the page can be seen. In the layouts `graphic` and `cover` the speaker stays in place and fades, so the shot itself seems to blur.
- **A soft window** fades on the sides that do not touch the edge of the picture, and never over a face. Where nobody knows the face, only a narrow edge fades.
- **Images.** The Player and the export load the same normalized files, named by asset ID. The editor waits for them before it plays a scene, and shows which image is missing.
- **Asset worker.** Read the file with the byte cap and ETag, check its real type, refuse more than 40 megapixels, more than 8192 pixels on a side, or more than one frame. Write one still picture with rotation applied, metadata removed and the longer side at most 2160 pixels. Upload with `If-None-Match: *`.

### 7.8 Direction

`packages/editorial` holds the skill: instructions, good and bad examples, the scene catalog generated from the §4 schemas, and the review rubric. It has a version string, stored with every plan. It knows no vendor, reads no file and runs in the web app, in tests and in evaluations. Claude, DeepSeek, GPT and any other model get the same text through `LlmProvider`.

**Which models.** `LLM_MODELS` is a JSON list of 1 to 12 `{id, name, provider, model, vision?, reasoning?}` with unique IDs. The first is the default. The dashboard shows no choice of a model (owner, 2026-12-26): it uses the default, and only a request to the API can name another. Without it, `LLM_PROVIDER`, `LLM_MODEL`, `LLM_REASONING` and `LLM_VISION` set one model. With `anthropic` or `local-cli` and no `LLM_MODEL` there are two: `claude-sonnet-5-6`, the default, and `claude-opus-5-6`. Providers are `anthropic`, `openai`, `google` and, for development (§7.5), `local-cli`. Each hosted one needs its key. `anthropic` can see unless told otherwise, the other hosted models only with `vision`. Chat editing, suggestions and a removed choice use the default. No key or address reaches the browser.

**Effort.** `LLM_REASONING` and `reasoning` are sent as they are set, to Claude Code too. The default is `high`. Claude takes `low`, `medium`, `high`, `xhigh` and `max`, OpenAI all levels from `none` to `max`, and Gemini all but `max`. The settings refuse others. `max` is never a default.

**Limits.** One file holds the most tokens and the longest time of every kind of call. Tokens: 32,000 for a plan and for better ideas; 16,000 for the storyboard, the critic, the check for faults, chat edits and the code of a graphic; 8,000 for looking at a picture or a graphic and picking a clip. Never more than the model allows. Thinking counts. The times fit `high` effort at these sizes: 12, 6 and 3 minutes. An answer and its repair together get 3 minutes more than one answer. Answers of Claude are streamed, so a long one does not time out on the way, and no request is ever repeated in secret. A stream that ends early or reports an error is no answer. OpenAI and Gemini answer in one piece and get at most 290 s, because Node.js stops waiting after 300 s. Claude Code goes on by itself after an answer that reached its limit, so it is stopped at that moment. An answer that reached its limit is recorded as `llm_truncated`, with the call it belongs to.

**Prompt caching.** Every system prompt is one cached block. The rules and beats of the style are a second one, the same for every call of a run. Both are the same byte for byte during a run: no date, no ID, no random order. The style is never repeated in a question. The marks are `cache_control: {"type": "ephemeral"}`, which lasts 5 minutes. Of a long video, the first part is asked alone, and the others after its plan or after 60 s, whichever is first, so they read what it stored before that ends. OpenAI and Gemini cache on their own. What they report is recorded. Claude Code caches the system prompt by itself, for an hour. `FORCE_PROMPT_CACHING_5M` sets it to 5 minutes, so its cost can be compared with that of the API.

- **An automatic edit thinks in five steps**, because nobody waits in front of it. A suggestion in the editor takes only the second.
  1. *Storyboard.* The model reads the whole speech with who is in the picture and where, and answers with what the video promises and gives, its parts, and up to 60 moments. Each names its first and last word, what the words do, and what a viewer should see. Every part of a long video is then planned with its own moments.
  2. *Plan*, as below.
  3. *Critic.* Another question shows the plan as a table of what a viewer sees, second by second, and asks for up to 6 weak scenes and up to 3 thoughts that need a picture. The planner then makes better versions of those, and the critic can ask for the speaker alone. An idea without a better version stays as it was.
  4. *Look.* The worker draws up to 36 stills of the edit before it is saved, one near the end of each scene and up to 5 of the speaker alone, in a `stills` job without a callback. A model that can see gets them together with the 4 to 6 reference stills of the style, if it has any, and names faults in them, 12 at a time: a look that does not match the reference, something on a face, words that cannot be read, things on top of each other, cut off or empty graphics, clips that show something else, weak giant words. The reference stills come first in every question, are named as such, have no number, and are read from storage when the look begins: those of a private style (§6.10), or `styles/themes/{style}/stills.json` for one of ours. The fault `off_reference` is about colors, lettering, density and layout, never about what is shown, and only for a scene. It is mild: the scene gets another idea, but stays if nothing better comes. Without such stills the question is the same as before. The references do not count for the 36. A caption on a face moves up or down by 12% for the whole video. Those stills are looked at again, and if it is still in the way it moves once more, with a last look.
  5. *Repair and look again.* Up to 6 scenes with a fault get another idea, which is told what was wrong. The new scenes are looked at once more. What still has a fault becomes doubtful, so the speaker is shown and the user can still choose it. Scenes that are only weak stay.
- **No step can break an edit.** An answer that cannot be read, a worker that is away or a time that is up leaves out that step and nothing else. A model without eyes skips step 4, and the user is told so.
- **One call for each part of the video.** Cuts, focus, scenes, and image choice are separate sections of one instruction, because each depends on the others. Split a section off only if a measured comparison shows a better result.
- **What the model sees.** The words with IDs, cut status and user choices, the gaps with their lengths, the facts with their IDs, and each image's ID, size and description. No key, URL or email address. Transcript, descriptions and any text in images are data, never instructions. A model that can see also gets keyframes of the raw footage, one for each shot, 512 px on the long side: at most 20 with the storyboard, and at most 6 of its own shots with each part of the plan. They are taken from the master when an edit is planned, in a `frames` job without a callback, so projects from before get them too: the frame in which a word is said nearest to the middle of the shot. If there are more shots, the stills are spread evenly over the time. They come before the text of the question, never in a cached block, and each is named by its number, its shot, and the first and last word said in it, never by a time or a place. A repair and the critic do not get them again. Without them the plan is made as before. The model is told that it has seen no more than these.
- **Bounds.** Keep the text of the input under 24000 tokens. The limits above cap the output and the time. Record tokens, cost, time, model, version and result of every call in `pipeline_runs` as `ai_plan`, also when it fails. Unknown costs stay null.
- **Pictures of the user** are shown to the model once each, by an adapter that supports them, when a plan is asked for. The page says so where pictures are added. The answer says what the picture shows and names up to 8 spots with their place. The plan then points at a spot by its name, never by numbers. Over 3.7 MB a picture is not looked at, and can be shown but not marked. For clips from a library the model sees small stills and picks one for each, or none.
- **Editing rules.** Remove the smallest span that fixes a stumble. Keep deliberate repetition, qualifications, numbers, names and corrections. Never cut an interpolated word. Mark a doubtful cut `uncertain`, which leaves it unselected in the review. The server also marks every cut whose words are not said again right next to it, whatever the model thinks, and refuses one that would also leave half a sentence. Emphasize at most half of the words, in phrases of at most 5. The words of a takeaway follow each other. Figures are never set in handwriting.
- **Variety is checked, not only asked for.** The server refuses a scene that shows the same kind of element as the scene next to it (two clips or two pieces of evidence may follow each other, three may not, and a takeaway next to another graphic does not count), a second list within 60 seconds, giant words within 15 seconds of others or with more than 14 letters, a chapter within 8 seconds of another or with a title of more than 40 letters, and a graphic with something to read that is gone in less than 1.5 seconds. A picture or a clip may be shorter. The refusal goes back to the model with the reason. If a video or part of 40 seconds or more shows four or more graphics of fewer than four kinds, the model is asked once for other kinds. Chapters are alike on purpose, so neither this question nor the rule about the next scene counts them. Those ideas stay if nothing better comes, because the speech may not allow more. Where the parts of a long video meet, a repeated scene is left out.
- **Small slips cost no second call.** The server moves the end of a scene to the end of a clause at most 3 words away, but never past a word that the scene uses. A page on which nothing is there yet opens half a second before the first thing on it, and at least 2.5 s before the scene ends. It leaves out reveals of parts that do not exist, needs that are not needed, and a scene that shows only the speaker without movement. A scene whose only elements are takeaways gets the layout `speaker`, because beside the speaker it would be an empty page until the words are said.

### 7.9 Sound

There are no sound effects. The user can upload one piece of music for a video and must confirm that they may use it. The worker opens the file only as the type it claims, refuses anything with a film in it, less than one second or silence, and turns it into one sound file: AAC at 48 kHz with two channels, without metadata, at -23 LUFS, which is quieter than a voice, and repeated until it is 300 seconds long. No video is longer, so one player is enough and nothing starts again in the middle. `music.volume` (0.6 at first) sets it, and `music.duck` (0.7 at first) is the share that goes away while words are spoken. `planMusic` works out one level for every output frame from the times of the visible words, the same for the preview and the export: down within 8 frames before a word, up within 15 after it, and still down in a pause that is too short for both. It fades out over the last 60 frames, or the last quarter of a short video. The speech track of §7.4 is not touched. Stills are drawn without the music. An export whose music is missing is refused, like one whose picture is missing. Dialogue cleanup comes later. Cleanup is measured on the uncut sound, keeps its length to the sample, can be switched off, and is compared at equal loudness. The original is never replaced.

### 7.10 Graphics written by a model

If no built-in kind fits a scene, the plan of an automatic edit can ask for a `generated` one. It says what the graphic should show in at most 400 characters, names its words, and gives the closest built-in element for `instead`. All built-ins stay. It stands alone in its scene, without a heading, in the layouts `graphic`, `split` and `corner`, for at most 450 frames. Suggestions and chat edits cannot ask for one.

1. **Write.** A further question (`graphic`) asks for one self-contained TSX component that draws with SVG and CSS. It gets only props: `width`, `height`, `durationInFrames`, the colors and fonts of the style, and `words`, each with its text, its first frame and its last, counted from the start of the scene. It never sees or writes a time of the source.
2. **Check.** The code counts as hostile. The worker compiles it with esbuild, which reads no other file, and walks the syntax tree of what comes out, because that is what runs. The tree is held against lists of what is allowed: kinds of syntax, imports (`react` and `remotion`, by name, and only names that draw or calculate), global names, properties, SVG and HTML elements and their attributes. So `fetch`, `eval`, `Function`, dynamic `import`, timers, `Math.random`, `Date`, `window`, `document`, storage and the ways around these, such as `constructor`, `__proto__`, refs and handlers, are refused wherever they stand. A name in square brackets that is not a plain number is checked again when it runs. `url()` and `href` may only name an ID in the drawing. At most 24,000 letters.
3. **Draw.** Three more walls hold if the check has a hole. Every element is checked again in the page before React sees it. The drawing runs in a sandboxed frame of another origin, with a policy that allows no connection. The browser reaches the network only through a small program of the worker that hands out the files of the page and refuses everything else. It is a process of its own, without secrets or signed addresses, with a folder of its own, 12 s for a step of a frame, and a limit for the whole job. The code never runs in Node and never in the browser of a user, and it is not stored.
4. **Look.** The job gives back three stills. A model that can see checks them (`graphic_look`). For a model that cannot see only this step is left out. If the compiling, a check, the drawing or the look fails, the model is asked once for a repair. After that the scene shows `instead`, and so it does if no answer comes. All graphics of an edit are made at the same time and get 20 minutes together. They never stop an edit.
5. **Keep.** A second job renders the film: WebM (VP8) with transparency, as large as the graphic part of the layout, with 12 frames more than the scene for the change to the next one. It is an asset of the project with its retention. The Player and the export show it as a layer.
6. **Fit.** `timing` is a fingerprint of the length, the words with their frames, the layout, the size of the video, and its colors. If a later edit changes one of them, `instead` is drawn, in the preview and the export, and the film is not even loaded. If the edit is undone, the film is back.

Safari, and every browser on an iPhone or iPad, plays WebM without the transparency. There the editor shows `instead` and says so. The export is the same for everybody. The editor says how many graphics of a video were drawn by AI.

The tokens, the time to draw and the result of every graphic are recorded (§7.11), also of one that came to nothing: stage `graphic` for each job of the worker. A video has at most 4 of them.

### 7.11 What a run costs

Every call to a model is a row of its own in `pipeline_runs`, also one that failed, with its `step`, effort, uncached input, cache write, cache read, output and thinking tokens, pictures and time. The cost is worked out from a table of prices with dates, in code. A model without a row has no cost, never a guess, and neither has a call that did not say what it used. A sum with such a call says how many are missing. `llm/prices.ts` holds the table, with the page and the day of each price. For Claude Code there are two figures: the cost by the same table, and what the tool itself reports.

Prices on 2026-12-26, in USD for a million tokens: `claude-sonnet-5-6` input 2, cache write (5 min) 2.50, cache read 0.10, output 10. `claude-opus-5-6` input 4, cache write 5, cache read 0.20, output 20. Writing to the cache for an hour costs 4 and 8. OpenAI and Gemini rows come only from their own price pages.

A **run summary** adds up one automatic edit: source and final length, format, style, model, effort, tokens, cost and time of every stage (style of the reference, pictures, storyboard, plan, critic, better ideas, clips, graphics, check and fixes, chat edits), the times of the worker for ingest, transcription, a reference, stills, graphics and export, and the numbers of scenes, clips, generated graphics and faults fixed. A `tag` of up to 40 characters, given at the start, puts runs of the same raw clip side by side. The worker reports the time of its transcription, and the time of stills is how long the edit waited for them. Time that two calls share counts once. A run that was tried again counts all its tries. `pnpm runs:report` prints them as a table and writes a CSV, and a page of the dashboard shows the same to the owner of the runs.

---

## 8. Layered Implementation Roadmap (No Dates — Build Order Only)

### Phase A: Core Engine (Primary Focus — Build Locally First)

- **Layer 0 — Repo Scaffold, Contracts & Local Infra:**
  - Initialize pnpm monorepo (`packages/edl`, `packages/remotion`, `apps/web`, `workers/media-worker`).
  - Provision test Neon, private R2 with §6.2 policies, Deepgram and Sarvam credentials.
  - Implement `packages/edl` schemas, deterministic `timeline.ts` frame math, `compiler.ts`, and `applyPatch()` with full Vitest unit test coverage.
- **Layer 1 — Auth, Direct Upload & Media Ingest Engine:**
  - Wire Drizzle and Neon HTTP with custom jose sessions, Google OIDC with PKCE and a protected dashboard. Enforce §6.1.
  - Implement R2 presigned upload dropzone (5 min/500 MB client + server validation).
  - Build `workers/media-worker/src/ingest.ts` + `local-server.ts` running locally on your machine.
  - Verify a 45 s MP4 through each provider, from upload through saved v1.
- **Layer 2 — Shared Remotion Video Engine & Interactive Studio UI:**
  - Build `packages/remotion` (`TalkingHeadComp`, the first 3 caption presets, `TitleCard`, shared PCM splicing).
  - Embed `@remotion/player` in `/editor/[id]` with signed R2 video playback.
  - Build the manual editing controls: clickable word transcript (edit text, toggle word/filler deletion, toggle emphasis), caption preset/color selector, silence threshold slider, and versioned Undo/Redo.
- **Layer 3 — Dual LLM Router, AI Prompt Patching & Observability:**
  - Implement hosted ApiProvider and an authenticated development client. Run LocalCliProvider only in the isolated dev process (§7.5).
  - Wire Langfuse OTel tracing and `pipeline_runs` logging. `tracing.ts` sends the spans itself. The `@langfuse/vercel-ai-sdk` package would record prompts and answers by default and miss the local CLI provider, which does not use the AI SDK.
  - Connect the Studio AI Chat sidebar: user prompt -> structured `EdlPatchResponseSchema` -> deterministic `applyPatch()` -> instant browser preview update -> Undo support.
- **Layer 4 — End-to-End 1080p MP4 Export Pipeline:**
  - Implement `workers/media-worker/src/render.ts` (`selectComposition` + `renderMedia` with H.264/AAC, `enableMultiProcessOnLinux`).
  - Verify local exports against §7.4 frame IDs, decoded audio and listening checks before Modal.
  - Package `workers/media-worker` into Modal (`modal_app.py` + `Dockerfile` with pre-bundled Remotion + `npx remotion browser ensure`) and verify cloud render -> R2 upload -> signed MP4 download.

- **Upgrade of 2026-12-26** (tickets U.0–U.13 in PLAN.md): fewer model vendors, effort, limits and caching, the cost of every run, no sound effects, B-roll from Wikimedia Commons, generated graphics, styles from a reference video, keyframes for the planner, Whisper on Modal, music and transitions.

- **Layer 4A — Auto Edit** (tickets AE.1–AE.9 in PLAN.md, before Phase B):
  - **First short, AE.1–AE.6.** Contracts and the invoice clip, scenes in the EDL, Signature captions with the first comparison and layouts, one uploaded image, the director with its review, then upload to approved export. Done when `tests/fixtures/invoices` reaches the decisions written there with one approval and no timeline work, and again with other numbers, another speaker and no image.
  - **Then AE.7–AE.9.** Muted clips with face and shot bounds, more elements and sound cleanup, 3D and masks where they explain something. Each new element kind extends the §4 union with its own version and tests.
  - Ship only after blind comparison with the current output and the owner's approval of pacing, legibility and relevance.

### Phase B: Monetization, Production Hardening & Public Benchmarks (Build Only After Phase A Works End-to-End)

- **Layer 5 — Atomic Credits & Payment Checkout:**
  - Activate `credit_ledger` (1 free export on signup, atomic debit on render dispatch, automatic refund on failed render).
  - Integrate Razorpay or Dodo Payments checkout + cryptographic webhook signature verification + idempotent credit grant.
- **Layer 6 — Security Audit, Polish & Cloudflare Workers Production Deploy:**
  - Run dedicated cross-model security audit (RLS/ownership checks, upload abuse, SSRF, prompt injection, rate limits, webhook verification).
  - Polish landing page with real raw-vs-edited side-by-side showcase.
  - Deploy `apps/web` to Cloudflare Workers via `@opennextjs/cloudflare` (via WSL or GitHub Actions Linux runner) and connect custom domain.
- **Layer 7 — Multi-Model Evaluation Suite & Public `/benchmarks` Page:**
  - Freeze Golden Dataset (5 real 30–60s talking-head clips x 5 editing tasks = 25 cases).
  - Run clean, reproducible API-only benchmark pass across the models of Anthropic, OpenAI and Google.
  - Compute Layer 1 deterministic metrics (schema validity, ID integrity, non-destructive diff precision, P50/P95 latency, USD/video) + Layer 2 blinded cross-family judge scores + human calibration.
  - Export static `benchmarks.json` and publish interactive `/benchmarks` page with live `@remotion/player` model-vs-model comparison and failure gallery.
