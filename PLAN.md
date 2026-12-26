# ReelChemy · Layers 0–4

- [x] Merge the architecture decisions into [SPEC.md](SPEC.md) and [AGENTS.md](AGENTS.md). Documentation only. No database migrations or environment changes applied.
- The code of AE.1 to AE.6 is written. AE.6 is not ticked, because it still needs the real clip and model named in its status. The code of Layer 4 is written. 4.4, 4.5 and 4.6 are not ticked, because each still needs a live step named in its status. Do those before release. Ticket 1.5 is skipped for v1, per CLAUDE.md.
- On 2026-12-24 all 42 `.mjs` files became strict TypeScript at the user's request, without a change in behavior. The names in this plan are the new ones. Node 22 runs them directly, so nothing is compiled first.

## Upgrade of 2026-12-26

Asked for by the owner. The decisions are in SPEC.md §§1–8, the rules for each ticket are here. One commit for each ticket, after `pnpm typecheck && pnpm test`. Migrations are written and tested on PGlite, and the owner applies them.

- [x] **U.0 Decisions.** SPEC.md, AGENTS.md and this list. Documentation only.
- [x] **U.1 Providers.** Only `anthropic`, `openai` and `google`, and `local-cli` for development. Remove cerebras, groq, sarvam, openrouter and server from the LLM code, settings, docs and tests. Sarvam speech-to-text stays. A local Codex client only if its isolation and token counts can be proven with the installed version.
  - Env removed: LLM_SERVER_URL, LLM_SERVER_KEY, OPENROUTER_API_KEY, CEREBRAS_API_KEY and GROQ_API_KEY. LLM_MODEL is optional for `anthropic` and `local-cli`. The web app no longer reads SARVAM_API_KEY. An old LLM_PROVIDER or LLM_MODELS that names a removed provider stops the start with a clear error. Schema: none. The Codex client is decided separately.
- [x] **U.2 Effort and limits.** Effort from the settings, default `high`, up to `max` for Claude, and for Claude Code too. Token and time limits of every call in one file. Streamed answers of Claude. `llm_truncated` recorded for each call.
  - Env: LLM_REASONING and `reasoning` in LLM_MODELS default to `high`, also take `xhigh` and `max`, and refuse `none` and `minimal` for Claude, with a clear error at the start. Schema: none. The limits are in `apps/web/src/lib/llm/limits.ts`. OpenAI and Gemini are not streamed, so their calls end after 290 s.
- [x] **U.3 Prompt caching.** Cached system prompts, the style as a second cached block, the first part of a long video alone, and cache tokens recorded on their own. Caching proven on for Claude Code too.
  - Env and schema: none. Until U.4 `pipeline_runs.inputTokens` still holds all input together. Checked with Claude Code 2.1.358 and our own arguments: the second of two calls read 12,557 tokens of the instructions from the cache.
- [x] **U.4 Cost and time.** A row for every call, the price table, the times of the worker, the run summary, the comparison tag, `pnpm runs:report` and the page `/dashboard/runs`.
  - Schema: `0013_run_costs` adds `run_id`, `step`, `effort`, four kinds of input tokens, `images` and `reported_cost_usd` to `pipeline_runs`, the stages `transcription` and `stills`, and `edit_runs.tag`. Env: none. U.7 adds its call to `STAGE_OF` in `run-report.ts` and counts its element in `db/run-reports.ts`.
- [x] **U.5 No sound effects.** Remove the files, the script, the component, the operations and the prompt. Old documents still load and play.
  - Schema: `sfx` and the `sound` of a reveal stay readable. `add_sfx` and `remove_sfx` are gone, and so is the limit of 12 sounds a minute, because nothing adds one. The reducer stores `sound: null` in new and changed reveals. No migration and no env change. Instructions `director-10`.
  - `tests/old-sounds.test.ts` opens, edits, undoes and approves old documents and proposals.
- [ ] **U.6 Wikimedia Commons only.** Remove Coverr. Photos and video files, licences, etiquette, a cache of 24 hours in the database, and credits in the video only if the user wants them.
- [ ] **U.7 Generated graphics.** SPEC.md §7.10.
- [ ] **U.8 Reference video.** Private styles, SPEC.md §6.10, and the offline script for our own.
- [ ] **U.9 Keyframes.** Up to 20 for the storyboard and 6 for each part of the plan.
- [ ] **U.10 Compare with the reference.** The stills of the style in the check for faults. Limits unchanged: 36 stills, 6 fixes, two looks.
- [x] **U.11 Whisper on Modal.** In the image, checked by `scripts/check-container.ts`. Selectable for each project.
  - Status: the image was built and checked with Docker on Linux, without a network. It was not deployed to Modal. A second FFmpeg (9.1) runs Whisper, so the other jobs keep theirs. With two or more in `STT_PROVIDERS`, the start box offers the choice.
  - Found on the way: FFmpeg 8 cuts words in pieces, so it is refused now. No database change. Env: `STT_PROVIDERS` (web), `WHISPER_FFMPEG_PATH` and `WHISPER_THREADS` (worker), all optional.
- [x] **U.12 Music and transitions.** One uploaded piece of music, lowered under speech, and the four named transitions.
  - Schema: `music` in the document and `transition` in a scene, both optional, with `set_music` and `update_music`. Old documents draw and sound as before. Migration `0014_music`: `project_assets.rights_confirmed_at`, the audio types, and new versions of `create_asset` and `hide_asset`. Apply it before the web app that uses it. No env change. Instructions `director-11`.
  - Still open: the exact signed size and type of the three audio types on real R2 (SPEC.md §6.6).
- [ ] **U.13 Measure.** By the owner: the same raw clips with Sonnet 5.6 and Opus 5.6, compared with `pnpm runs:report`.

## Auto Edit

- [x] **AE.0 Reference review and plan.** Reviewed the tutorial and both vertical reels in `References/`, the local Simcraft video skills and the current caption, prompt and composition paths. Read the [creative and engineering plan](docs/auto-edit.md) and [four-frame concept](docs/auto-edit-storyboard.png). Files changed for this planning ticket only — PLAN.md, docs/auto-edit.md and docs/auto-edit-storyboard.png. No schema, environment, dependency or app changes.
  - Verified the linked files, `pnpm typecheck` and `pnpm test` (743 tests in 35 files). This checks the existing app. The storyboard is an illustration and the proposed features are unbuilt.
- **Approved by the owner on 2026-12-24**, as a priority before Layer 5. SPEC.md §§1 and 3–8 hold the contracts since AE.1. Work in order. Finish the live steps of AE.6 before AE.7. The open 4.4 listening and 4.5–4.6 cloud checks stay open. Repeat them with the new scenes before release. The example times and prices in the plan are estimates.

### First playable short

- [x] **AE.1 Scope and fixtures.** Amend SPEC.md §§1, 3–8 explicitly for a fourth default, scene operations, approval, owned assets and new job types. Keep source limits, the three old looks and the ban on web scraping. Add a consented 10–15 s raw clip, redacted image and expected transcript decisions in tests/fixtures. Capture current caption behavior. Verify the reported first-word issue separately from semantic emphasis with `pnpm exec playwright test tests/player.spec.ts` and a manual playback check.
  - Status: the DoD passes offline in Chrome. Nobody has listened to the clip yet, and no real person's recording has been used.
  - Files: SPEC.md, docs/{auto-edit.md,caption-baseline.jpg}, tests/{invoices.test.ts,player.spec.ts}, tests/fixtures/{invoices.ts,project.ts,legacy-edl.json}, tests/fixtures/invoices/{README.md,make.ts,speaker.ts,clip.mp4,invoice.png}, packages/remotion/tests/{legacy.test.tsx,__snapshots__}.
  - **The first-word report is about emphasis, not timing.** Played in the editor, all 32 words of the invoice clip light up in order in all three presets, 0 frames late. Exported frames show the same. But the compiler gives emphasis to the first word only, and nothing else ever chooses one. In Minimal Clean emphasis is the only color, so one word in the whole video is colored. AE.2 fixes the choice and AE.3 the look, for new projects.
  - Also seen: captions are split by word count, so "forty minutes per | batch." and "my | evenings." come apart. Signature groups by phrase (SPEC.md §7.6).
  - The clip is a drawn speaker with a free computer voice, so it needs no consent and is in git. Its README lists what an editor should decide. seedProject({clip: "invoices"}) opens it in the editor. **For AE.6 a person who agrees must record the same script** as tests/fixtures/local/invoices.mp4, because a drawing cannot show whether an edit feels right.
  - legacy.test.tsx freezes a saved edit and every frame of its captions in the three old presets. AE.2 and AE.3 must pass it unchanged.
  - Refined from the plan while writing the contracts: figures are read from the words by code and never come from the model, a scene goes inactive as a whole when a word it needs is removed or changed, reveals carry their own sound to stay within 25 operations, an image row is its own version, and the skill lives in packages/editorial instead of W/lib/llm so tests and evaluations can use it.
  - For AE.3, measured on the reference reels, in shares of the picture: graphic card x 6–94 %, y 7–43 %. Caption line at y 47 %. Speaker window x 20–80 %, y 58–84 %, with the head rising about 6 % above it. Closing speaker x 10–90 %, y 31–67 %. Captions show 2–4 words with a focus in roughly every second phrase, often not the first word. Counters run about 0.6 s and end on the word that names the figure.
  - Schema and env changes: none yet. SPEC.md names the ones to come.
- [x] **AE.2 EDL operations.** Update E/{schema,compiler,patcher,timeline,facts,scenes}.ts with backward-compatible scenes, lettering, manual overrides, gap protection and evidence IDs. Only new compiles select Signature. Test all-or-nothing patches, time mapping after cuts, protected words, invalid anchors, chart arithmetic and legacy snapshots with `pnpm exec vitest run tests/auto-edit.test.ts tests/patcher.test.ts tests/timeline.test.ts`.
  - Status: the DoD passes, with 914 tests in 39 files. The offline browser suite passes in Chrome (28 passed, 4 cloud tests skipped), where all 32 words light up at most one frame off in all four presets. Exported frames of the invoice clip show the new focus words. 16 deliberate faults in the new code each made a test fail. No live test was needed, and nobody has tried it on a real recording.
  - Files: E/{schema,compiler,patcher,timeline,index,facts,scenes,emphasis}.ts, R/captions/{CaptionLayer.tsx,Signature.tsx,pages.ts}, W/lib/{edits.ts,llm/patch.ts}, W/app/editor/[id]/Controls.tsx, SPEC.md §§3–4. Tests: tests/{auto-edit.test.ts,player.spec.ts,manual.spec.ts}, packages/edl/tests/{facts,patcher}.test.ts, packages/remotion/tests/captions.test.tsx, apps/web/tests/{prompt.test.ts,history.ts}. legacy.test.tsx and its snapshots pass unchanged.
  - **Scenes are stored and checked, but nothing draws them yet.** No screen offers them before AE.3, and chat cannot make them. The manual route would accept one.
  - **Signature is a plain stand-in** (R/captions/Signature.tsx): the current font, words brighten when spoken, focus and `script` words take the color. New projects get it now. AE.3 replaces it with the look of SPEC.md §7.6. Captions still split by word count, so "forty" and "minutes" can land on two captions.
  - For AE.3: `sceneStatus(edl)` gives each scene's frames, reveal frames and framing frame, or why it is inactive. `readComparison(element, edl.facts)` gives the bars, the unit and the result. Draw nothing for an inactive scene, and take no number from anywhere else.
  - For AE.5: `extractFacts` on the words that are still heard gives the figures to show the model. Pass `{requestedBy: "director", assetIds, operationIndexes}` to `applyPatch`. An error names the operation in the whole proposal, so the group at fault can be found. Without `requestedBy` nobody's choices are recorded or protected.
  - Figures are read strictly. Ranges, fractions, "one in ten", "nineteen eighty", "1.000" and bare "one" give no figure, and one without a unit cannot be compared. "About forty minutes" is read as 40, so the review in AE.5 must show the words next to the chart.
  - Emphasis needs sentence ends in the transcript. Without punctuation the whole video is one sentence and gets one focus. English is recognized by its share of function words.
  - Two test files changed because the defaults did: new projects have no capital letters, and the hook is no longer the first word.
  - Schema changes: EdlV1 gains the optional protectedGaps, speakerFocus, facts and scenes, a word gains lettering and userSet, and the presets gain signature. No database or env changes.
- [x] **AE.3 First composition.** Update R/{TalkingHeadComp.tsx,fonts.ts,captions,scenes}, shared assets and W/app/editor/[id] controls. Bundle fonts, draw the first comparison and paper stack, support speaker, inset and full graphic transitions, punch-in and an anchored cue. Verify a hand-authored fixture in both paths with `pnpm exec vitest run tests/captions.test.tsx tests/scenes.test.tsx` and `pnpm exec playwright test tests/parity.spec.ts`. Review phone-size stills.
  - Status: the DoD passes, with 956 tests in 40 files and the offline browser suite in Chrome. The hand-made invoice edit ([invoice-edit.ts](tests/fixtures/invoice-edit.ts)) looks the same in the editor and in the MP4 at 33 frames around every move and reveal: on average 3 of 255 apart, 5.2 at most. Phone-size stills were reviewed. Nobody has judged it on a real recording.
  - Files: R/{TalkingHeadComp,LoadFonts,Cues}.tsx, R/{theme,typeset,measure,fonts}.ts, R/captions/{Signature.tsx,phrases.ts,placement.ts,pages.ts,CaptionLayer.tsx}, R/scenes/*, packages/remotion/public/fonts, scripts/sync-assets.ts, M/{master,probe}.ts, W/app/editor/[id]/{Preview,Transcript}.tsx. Tests: packages/remotion/tests/{scenes,captions,cues}.test.tsx, tests/{media,probe,auto-edit}.test.ts, tests/{parity,manual}.spec.ts.
  - **Found and fixed: wrong colors in exports.** A clip in full range or with standard-definition colors came out with less contrast than the preview showed. Ingest now stores every clip as BT.709, and brings HDR into its range. Projects ingested before this keep their old files.
  - Signature sets Manrope and Caveat from files in the repository, on both paths. A word that no bundled font can write, such as Tamil or Hindi, uses a font of the computer, so the cloud container and the browser can differ there. Bundling Noto for these scripts is open.
  - Caveat joins its letters only loosely. It reads as handwriting, not as connected script. A more connected font can replace it in R/fonts.ts.
  - Where something is at a frame comes only from R/scenes/stage.ts. `getShots(edl)` gives the layouts in order, for AE.6 too.
  - An export of the 10.6 s invoice edit takes 2.5 to 3 minutes on this computer.
  - Schema and env changes: none.
- [x] **AE.4 One owned image.** Add W/db project asset records and migration, upload and project routes, signed worker processing in M, asset selection in Studio and a frozen manifest for Player and export. Run `pnpm exec vitest run tests/project-assets.test.ts` for invalid bytes, ownership, expiry, retries and missing inputs. Prove new MIME and length rules on real R2 before enabling direct upload.
  - Status: the DoD passes, with 967 tests in 41 files. On the real R2 bucket a signed upload is refused unless its type and exact size match, for PNG and JPEG. The Images panel, a scene with a picture and a missing picture were checked in Chrome. The full browser suite and the cloud worker have not run with this change.
  - Files: W/db/{schema,assets}.ts, W/db/migrations/0005_assets.sql, W/lib/{assets,asset-client,asset-rules,render,project-view}.ts, A/projects/[id]/assets, A/webhooks/worker/asset, W/app/editor/[id]/{Images,Preview,Studio}.tsx, W/app/editor/[id]/useAssets.ts, M/{asset,picture,draw,render,run,job}.ts, workers/media-worker/{dispatch,modal_app}.py. Tests: tests/{project-assets,render,dispatch,r2.live}.test.ts, tests/images.spec.ts.
  - The worker reads the picture itself, turns it upright, limits its size and writes a new file of the same type without camera notes. Only that copy is ever shown or exported.
  - An export freezes the list of its pictures when it starts. Removing a picture later hides it from the panel, and old versions that use it can still be played and exported.
  - Simpler than first planned, and SPEC.md says so: a picture is never replaced in place, and it expires with its project's files.
  - **Before use outside tests:** apply migration 0005 to Neon, and deploy the Modal worker again for the new asset job.
- [x] **AE.5 Director and review service.** Add packages/editorial with the versioned instructions, examples, scene catalog and rubric, W/lib/llm/director.ts, W/db proposal records and migration, project proposal routes and telemetry. Validate through the shared reducer. Run `pnpm exec vitest run tests/director.test.ts tests/proposals.test.ts` with multiple provider fixtures. Assert bounded repair, stale and duplicate handling, review dependencies, one revision and no generation before approval.
  - Status: the DoD passes offline, with 1018 tests in 44 files and answers written by hand. A real model was first asked during AE.6, see there.
  - Files: packages/editorial, W/lib/llm/{director,run,patch,types,api-provider,local-client,tracing}.ts, W/lib/{proposals,telemetry,edits,project-view}.ts, W/db/{schema,proposals,versions}.ts, W/db/migrations/0006_proposals.sql, A/projects/[id]/proposals. Tests: packages/editorial/tests/plan.test.ts, tests/{director,proposals}.test.ts, tests/fixtures/plan.ts.
  - **One call plans everything**, with at most one repair. Every idea is tried on its own with the real reducer. What still fails is left out and counted, so one bad idea never costs the user the good ones.
  - The server does not trust the model about cuts. If the removed words are not said again right next to the cut, the idea is marked uncertain, and the review leaves it unselected.
  - The instructions take about 4,200 of the 12,000 input tokens. A minute of fast speech still fits.
  - Approving asks no model. It applies the accepted ideas as one version and can start an export of exactly that version. A repeated request gives the same version and the same export.
  - Sarvam answers with at most 4,096 tokens, so a long video can end in a cut-off answer there. Since AE.6 its one repair asks for a shorter answer.
  - Schema: the new table edit_proposals with open_proposal() and approve_proposal(). **Migration 0006 is not applied to Neon yet.** No env changes.
- [ ] **AE.6 First integrated export.** Connect upload, Studio review, change-one-scene, approval, preview, history and optional automatic export. Run `pnpm exec playwright test tests/auto-edit.spec.ts tests/export.spec.ts` with the actual local worker. Then run a consented raw clip through an actual configured provider. Review the downloaded invoice short with and without its image, with changed numbers and without manual timeline edits. Record measured cost, time and creator feedback before expanding scope.
  - Status: the code is written and the offline part of the DoD passes, with 1043 tests in 45 files and 35 browser tests in Chrome. The 4 cloud tests were skipped. A raw clip becomes a suggestion, a review, one approval and an exported MP4, with the real local worker and an answer written by hand. That took about a minute for the 10.6 s invoice short on this computer. Frames of the MP4 were looked at. Nobody has listened to it.
  - **Still open, and why this is not ticked:** a consented recording of one speaker as tests/fixtures/local/invoices.mp4, taken through the app itself, and a creator's opinion of the result.
  - **First real model.** On 2026-12-24 sarvam-105b planned the edit of a 59.9 s podcast clip from the owner, 7 times with instructions that improved in between, in 12 paid calls. Sarvam also transcribed it, in 8.4 s. The worker's own code exported the last plan. All of this ran in scripts, not through the app.
    - A plan with its repair took 5 to 12 s and about 13,000 to 15,000 input and 2,800 to 5,500 output tokens. Sarvam reports no price. Two of the 7 tries, one of them with thinking, were cut off at 4,096 tokens.
    - The last plan had 6 usable ideas and 2 that were left out: one tried to cut a pause, one had scattered words. It opens on the speaker and comes back for the end. Its weakest phrase is a filler ("all of this"), so the review is needed. It made no figures up.
    - Its IDs are often one word off, but it copies text correctly. Hence `says` (SPEC.md §6.7), which decides. It also called half sentences false starts, which are now refused.
    - Asking to correct only the refused ideas works better than asking for everything again, which returned the same mistakes.
    - The first export showed takeaways next to an empty page. They now lie over the speaker.
    - A clip with two people and wide shots does not suit the fixed crop: the middle of a wide shot is empty. That is AE.7.
    - A phrase of a takeaway is also in the caption below it. Since CF.8 the caption makes way.
  - Files: W/app/editor/[id]/{AutoEdit,Idea,Sample,Studio,Preview,Export}.tsx, W/lib/{proposal-client,review,edit-store,proposals}.ts, W/db/proposals.ts, packages/editorial/src/{plan,check}.ts. Tests: tests/auto-edit.spec.ts, apps/web/tests/{review,studio}.test.ts, and cases in tests/proposals.test.ts and packages/editorial/tests.
  - **The browser tries out ideas with the server's own code** (applyGroups). So it can play a cut before it is made, show the words that are left, and name an idea that does not work with the others. The server checks all of it again.
  - Each scene shows a small layout with stand-in shapes, never a graphic from the user's figures. Those are drawn after the approval.
  - Found by the browser test and fixed in AE.5's code: a doubtful cut, which starts unselected, removed every scene about its words from the plan. Now both are offered, and the user chooses.
  - Which ideas are ticked is kept in the page only. After a reload the plan and its changes are there, and the ticks start again.
  - The cost of a suggestion is stored in pipeline_runs but not shown to the user.
  - Schema and env changes: none. Migrations 0005 and 0006 must be applied to Neon before `pnpm dev` can open a project.

### From upload to finished video

Approved by the owner on 2026-12-24. The plan is [docs/create-flow.md](docs/create-flow.md). It takes over AE.7's B-roll and the lists, grids and drawn marks of AE.8.

- [x] **CF.1 Default style and motion graphics.** Layouts `band` and `cover`, and the elements evidence, figure, list, card and clip. Check with `pnpm exec vitest run packages`.
  - Status: frames of every element in several layouts were rendered with real footage and looked at.
  - A model never gives a position in a picture, a file or a time. It names a mark, a picture or a search, and `check.ts` resolves each name.
- [x] **CF.2 Pictures as evidence.** A model looks at each picture once and names what can be pointed at. Sonnet or Opus, by choice. Check with `pnpm exec vitest run tests/stock.test.ts tests/cli.test.ts tests/run.test.ts`.
  - Status: tried with the real Claude Code on three pictures. Every mark was drawn on its picture and sat on the right spot.
- [x] **CF.3 B-roll.** Clips from Coverr, and Wikimedia Commons for a named person, place or thing. Check with `pnpm exec vitest run tests/project-assets.test.ts tests/stock.test.ts`.
  - Schema: migration 0007. Env: optional `COVERR_API_KEY`.
  - Many portraits on Wikimedia are CC BY-SA and are not used. Pixabay is not connected.
- [x] **CF.4 Pauses and sounds.** Gentler pauses by default, and five new sounds, which came with CF.1.
- [x] **CF.5 Automatic run.** From ingest to MP4 without a click. Check with `pnpm exec vitest run tests/run.test.ts`.
- [x] **CF.6 Start box.** Video, pictures, wish and model in one place. There is one style, so there is no choice of it yet. Check with `pnpm exec vitest run apps/web/tests/start.test.ts`.
- [x] **CF.7 Result.** The progress and the finished video on the dashboard, with download, credits and edit. Doubtful cuts wait in the editor. Check with `pnpm exec playwright test tests/dashboard.spec.ts`.
- [x] **CF.8 Trial.** A real clip, a real model, real clips and a real export.
  - Status: on 2026-12-24 a 59 s podcast clip and one demo picture went through the whole start box with Claude Code (Sonnet), Coverr and a real export. The database, the storage and the speech service were local stand-ins, so **the run with Neon, R2 and real speech is the owner's test.**
  - Planning took 39 s, the clips 28 s, the export 6.6 minutes. The plan had 9 scenes with 2 clips, and 2 doubtful cuts waited in the editor. The highlighter sat on the line that was spoken about.
  - Fixed after looking at the frames: a takeaway beside the speaker now takes the place of the caption, so nothing is written twice or over the face. A clip that opens a scene is there from the start of the move. The paper is drawn wherever the speaker does not cover it, also after a very short shot. Bullets are ticks, so the instructions keep them away from headings that say no.
  - On Windows and macOS the export now draws with the graphics card: 181 frames took 33 s instead of 55 s on this computer. The whole export was not timed again.
  - Open: a phrase that is still being said when a scene closes can cross the face for a few frames, because words never move while they show.

- [x] **CF.9 Up to five minutes.** Files up to 5 minutes and 500 MiB, planned in parts of about a minute. Check with `pnpm exec vitest run packages/editorial/tests/parts.test.ts tests/director.test.ts tests/probe.test.ts`.
  - Status: on 2026-12-24 a 295 s video (the podcast clip five times in a row) went through the start box with real Sonnet and Coverr, and local stand-ins for the database, storage and speech. The trial's sign-in could not be renewed, so its export was made again outside the app from the same edit.
  - Times on this computer: preparing 97 s, plan 85 s for 5 parts, clips 38 s, export of 282.8 s 19.6 minutes (7.2 frames a second). The renderer used up to about 3 GB of memory. The plan has 49 scenes, about 10 in every minute.
  - Sound and picture do not drift: the sound is within 0.1 ms of the source at 9 places up to 277 s, and the picture is the exact frame at 8 places up to 259 s.
  - Schema and env changes: none. The Modal worker must be deployed again, if one is used.
  - Open: a scene that follows another in the next part is planned without knowing its layout. The editor loads the whole soundtrack first, 58 MB for five minutes.

- [x] **CF.10 Website.** Home page with navigation, and one look for home, sign-in, dashboard and editor. Asked for by the owner on 2026-12-25, ahead of the landing page of Layer 7. Check with `pnpm exec vitest run apps/web/tests/google.test.ts`.
  - Files: W/app/{page,layout}.tsx, W/app/{globals.css,icon.svg}, W/components/{Site,Demo}.tsx, W/app/(auth)/login/page.tsx, W/app/dashboard/*, W/app/editor/[id]/* (colors and panels only), scripts/make-demo.ts, apps/web/public/demo/*, apps/web/tests/google.test.ts.
  - Colors have names in globals.css (`page`, `ink`, `accent` and so on). The class `studio` gives the same names dark values, for the editor. Do not use palette colors such as `neutral-700`.
  - The demo is the drawn invoice clip with the hand-made edit of tests/fixtures/invoice-edit.ts, exported by the real code. The page says so. Replace it when a creator allows a real recording to be shown.
  - The home page reads the session cookie to choose its buttons, so it is rendered on every request.
  - Schema and env changes: none.

### Studio

Approved by the owner on 2026-12-25, for S1 to S8. The plan is [docs/studio-plan.md](docs/studio-plan.md).

- [x] **S1 Formats.** Vertical and horizontal videos, chosen by the upload or the user, and changed in the editor at any time. Check with `pnpm exec vitest run packages tests/run.test.ts tests/ingest-worker.test.ts`.
  - Status: stills of every layout were rendered in 1920x1080 and looked at. Not tried yet: a whole horizontal video through the real services.
  - Files: E/{format,schema,compiler,patcher}.ts, R/scenes/{stage,SpeakerLayer,SceneLayer}.ts*, R/captions/*, M/{master,ingest}.ts, W/db/{schema,runs}.ts, W/lib/{ingest,run,start-client}.ts, W/app/dashboard/{StartBox,RunCard}.tsx, W/app/editor/[id]/{Studio,Preview,Sample,Idea,Controls}.tsx, packages/editorial/src/{instructions,video,look}.ts.
  - Schema: migration 0008, a column `format` in `edit_runs`. Env: none. The Modal worker must be deployed again, if one is used.
  - Fixed after looking at the stills: the last caption of a paper scene before a `band` was white on the paper. It now keeps the place and the colors of its scene.

- [x] **S2 People.** Nobody is cut in half, with one person or several. Check with `pnpm exec vitest run packages/remotion/tests/people.test.ts tests/faces.test.ts` and `pnpm exec playwright test tests/people.spec.ts`.
  - Status: all offline browser tests pass. In the preview, both people are on the same exact frame after every seek. Checked on 2026-12-25 with three podcast clips from `References/Style-1`, which are not in the repository. YuNet looked at every one of their 1,256 frames, in both formats and four layouts. No real face is cut. What remains are three frames in which a hand or a cup was taken for a face for a moment. Stills of halves, windows and wide shots were looked at.
  - Files: M/faces/*, M/{ingest,process}.ts, workers/media-worker/models/*, E/{schema,compiler,patcher}.ts, R/scenes/{people,film,SpeakerLayer}.ts*, R/TalkingHeadComp.tsx, W/lib/ingest.ts, W/app/editor/[id]/{People,Studio}.tsx.
  - Schema: migrations none, the views are in the EDL. Env: none. No new dependency: the usual runtime for the model is 300 MB, and ours is about 250 lines. About 8 s for a 16 s clip on this computer.
  - Older projects keep their crop until the video is uploaded again.
  - Open: "Follow the speaker" from the plan is not there, because nothing knows yet who is speaking. Someone who moves far, or a camera that pans, is followed in steps and not smoothly. If the face then does not fit the crop, the whole picture is shown.

- [x] **S3 Style folders.** A folder in `styles/` is all it takes to add, change or remove a look. Paper and Studio Cards. Check with `pnpm styles:check`, `pnpm exec vitest run packages tests/run.test.ts` and `pnpm exec playwright test tests/styles.spec.ts`.
  - Status: all unit tests pass. Of the offline browser tests 38 passed in one run. One in tests/auto-edit.spec.ts failed while the computer was also rendering stills, because the stand-in model answered before the test clicked "Cancel". Alone it passed three times out of three. The dashboard test makes a finished MP4 in Studio Cards. Stills of Studio Cards were looked at in both formats, with every layout and most kinds of graphic. Paper is drawn exactly as before, which a test checks. Not tried: a real model with the new rules, and the real services.
  - Files: styles/*, scripts/{styles,dev}.ts, workers/media-worker/scripts/style-preview.ts, E/{style,schema,compiler,patcher,format}.ts, R/{theme,style-check}.ts, R/scenes/*, R/captions/*, packages/editorial/src/{instructions,check}.ts, W/styles/*, W/components/StylePicker.tsx, W/db/{schema,runs}.ts, W/lib/{ingest,run,edits,proposals,start-client}.ts, W/lib/llm/director.ts, W/app/dashboard/StartBox.tsx, W/app/editor/[id]/{Controls,Sample,Idea}.tsx.
  - Schema: migration 0009, a column `style` in `edit_runs`. Env: none. The Modal worker must be deployed again once, if one is used. A new folder later needs no new worker.
  - Open: a style cannot bring a font yet. Studio Cards uses ours, where its reference has a small typewriter font and an italic serif. The speaker's head does not rise out of the window before S5. The curve, the chat and the table of two columns from the reference belong to S4.

- [x] **S4 Graphics and variety.** Six new kinds of graphic, made of the speaker's words, and rules against repetition that the server enforces. Check with `pnpm exec vitest run packages apps`.
  - New: `phrase` (small and large words), `contrast` (two sides, one may be crossed out), `steps` (a chain, a loop or a climb), `curve`, `icons` and `chat`.
  - Status: all unit tests pass (709 in packages and apps, 474 in tests). Offline browser tests: 35 passed in a full run and four in tests/auto-edit.spec.ts failed, because two of the new rules were too strict. After the fix all four pass; the others were not run again. Not tried: a vendor's own API, and the real services.
  - Checked with a real model on 2026-12-25: a podcast of 3 minutes with two speakers, from `Raw-Clips`, which is not in the repository. Four plans through the local AI tool took about 80 s each. The first minute had four or five kinds of graphic in all of them, with no figures or images to use. Stills of every scene of two plans, and most of a third, were looked at, in both styles and both formats.
  - Fixed after looking at them: a takeaway beside the speaker was tiny in horizontal Studio Cards. Three steps had very small text in a vertical video. A chat stood in the caption a second time. Some scenes were over in 1.3 seconds. The model used chats for plain statements.
  - Files: E/{schema,style}.ts, R/scenes/{Phrase,Contrast,Steps,Curve,Icons,Chat,SceneLayer}.tsx, R/scenes/{shapes,icons,words,element}.ts, R/captions/phrases.ts, packages/editorial/src/{instructions,check,parts}.ts, W/lib/review.ts, W/app/editor/[id]/Sample.tsx, styles/*.
  - Schema: migrations none, the new kinds are in the EDL. Env: none. The Modal worker must be deployed again, if one is used.
  - A project keeps the copy of its style. In a project made before with Studio Cards, choose the style again to allow the new kinds.
  - Open: the model often cuts a word that its own scene uses. The second request repairs most of these, and some scenes are lost. Horizontal videos mostly get the layout `split`.

- [x] **S5 Cutout and Kinetic Noir.** The speaker is cut out, and giant words stand behind the head. A third style, Kinetic Noir. Check with `pnpm exec vitest run packages apps tests/cutout.test.ts tests/render.test.ts`, `pnpm styles:check` and `pnpm exec playwright test tests/depth.spec.ts`.
  - Status: all unit tests pass (732 in packages and apps, 485 in tests), and all 40 offline browser tests. `tests/depth.spec.ts` goes the whole way: the editor asks, the real worker cuts the speaker out, and the word moves from the front to behind the head. An export through the real worker is checked in pixels by tests/render.test.ts. Two plans of a real model for the podcast in `Raw-Clips` had 8 and 2 giant words in 3 minutes. Not tried: the real services, and Modal
  - Edges: 240 frames of the podcast in `Raw-Clips`, which is not in the repository, were looked at on green. Hair, glasses and hands hold in motion. Of the microphone, a little sometimes counts as the person. Stills of giant words were looked at in both formats, in Kinetic Noir and Paper, as they come, stay and go.
  - Only one model was compared, not two or three: the MediaPipe Selfie Segmenter (Apache 2.0, 250 KB). Others need a download and a runtime of 300 MB. Ours is read and run by about 350 lines, without a new dependency.
  - Speed: about 55 s for 900 frames on this computer, so only scenes with giant words get an outline. An export with them takes that much longer.
  - Fixed on the way: the local worker refused the new job, which only the browser test showed. Two frames could wait for each other forever when a thread started slowly. A head that moves during a long shot made the box of the face too high, so the hair is now measured from the outline. In the first plans of a real model, giant words were in more than a third of all scenes, so 15 seconds must now lie between two of them.
  - Files: M/cutout/*, M/{threads,process,render,job,run}.ts, workers/media-worker/{dispatch,modal_app}.py, workers/media-worker/models/*, E/{cutouts,schema,style}.ts, R/scenes/{depth.ts,DepthLayer.tsx,film.ts,SpeakerLayer.tsx,SceneLayer.tsx,stage.ts}, R/{fonts,measure,style-check}.ts, packages/editorial/src/{instructions,check}.ts, W/lib/{cutouts,review,worker}.ts, W/db/{schema,cutouts}.ts, W/app/editor/[id]/{useCutouts.ts,Preview,Studio,Sample}, W/app/api/**/cutout*, styles/kinetic-noir/*.
  - Schema: migration 0010, a table `cutouts`. Env: none. The Modal worker must be deployed again, if one is used.
  - Open: black hair on a black wall gives no reliable outline, and then the words are in front. So they are in a vertical video if the head is close to the top edge. The preview needs up to about two minutes for the outlines after an edit with new giant words, and shows them in front until then.

- [x] **S6 Explainer, Documentary, Editorial.** Three styles: Clean Explainer, Golden Documentary and Bold Editorial. For them: a page of the speaker's own shot, chapters, up to three clips that share the picture, a window that fades into the page, white cards on a dark page, and gold or block-colored focus words. Check with `pnpm exec vitest run packages apps`, `pnpm styles:check` and `pnpm exec playwright test`.
  - Status: done. Type checks, style checks, 755 unit tests and 485 tests of the whole chain passed. In the browser 39 of 40 passed at once; the last one, a chat answer that gets lost, timed out while the computer was busy with other work and passed alone. No metered service was used.
  - Compared with the references: stills of all three styles in both formats, next to sheets with one picture for each second of the reference. The moments in `beats.json` have their times from those sheets. Looked at with drawn scenes that have every new part, and with plans of a real model for the podcast in `Raw-Clips`.
  - Real model: five plans (`director-8`). On the podcast, which has no parts, it made no chapter in any style. On a made-up talk with three tips it gave each tip one. With a clip search it put two clips side by side where the speaker names two things ("smaller cities, smaller countries"). The clips themselves were not fetched, so a whole video with found clips is still to be seen.
  - Fixed on the way: while a window grew, single frames could show another framing with a blurred bar (since S2). Old graphics no longer show through new ones when the layout changes, in every style. A chapter was refused if only the speaker was between two of them. The words on a clip lay too close to a large caption. A soft window ended in a thin line where its edge was between two pixels, and faded over the chin where no face was known.
  - Not made: footage that loses its color for one scene, timelines and branching diagrams, drawings such as a brain, and end cards. The page can be a run of colors but not a texture.
  - Files: E/{style,schema}.ts, R/scenes/{chapters.ts,stack.ts,Chapter.tsx,FootagePage.tsx,film.ts,people.ts,stage.ts,SceneLayer.tsx,SpeakerLayer.tsx,Clip.tsx,Heading.tsx,Paper.tsx,Phrase.tsx,Takeaway.tsx,Figure.tsx}, R/captions/*, R/{theme,typeset,style-check}.ts, packages/editorial/src/{instructions,check,plan}.ts, W/lib/{run,review}.ts, W/app/editor/[id]/Sample.tsx, styles/{clean-explainer,golden-documentary,bold-editorial}/*.
  - Schema: none in the database. Env: none. The Modal worker must be deployed again, if one is used.
  - Open: on a dark shot the blurred page is dark too. In a vertical video the fade above the head is short if the face is close to the top. Giant words are sometimes weak ones ("work"), which is for S7.
- [x] **S7 Thinking and checking.** Before the plan, the model writes a storyboard: what the video promises, its parts, and what each moment does. After the plan, a critic names weak scenes, repeated ideas and words that mean nothing alone, and the scenes are improved. Then stills of the real edit are drawn and looked at, and faults are repaired before the edit is saved. Check with `pnpm exec vitest run packages tests/run.test.ts tests/render.test.ts tests/dispatch.test.ts`.
  - Status: done with a real model (Claude Sonnet, through the local command) on the raw clip. Captions were planted on faces: every covered face was found, without a false alarm, and repaired. The plain edit had one real fault, words on a banner that is part of the recording, and it was repaired too. The pictures have to be seen for this, so a model without eyes skips the look, and the page says so.
  - Tests: type and style checks, 769 unit tests and all tests of the whole chain passed, and 40 of 40 in the browser. Three of them (a long WebM, giant words, the dashboard export) timed out or failed while the computer was busy with other work, and passed alone.
  - Files: packages/editorial/src/{think,check,instructions}.ts, E/timeline.ts (countCutWords), R/face-check.ts, M/{drawing,stills,export-checks,render,draw,job,run,local-server}.ts, workers/media-worker/{dispatch,modal_app}.py, W/lib/{check,stills,render-checks,run,proposals,run-progress}.ts, W/lib/llm/{look,director,run}.ts, W/app/dashboard/RunCard.tsx.
  - A fault costs one more idea for that scene, at most six in a video. If the new idea is faulty too, the speaker is shown. A caption on a face moves for the whole video, is looked at again, and moves once more if it has to.
  - Every export is measured: black or frozen stretches, silence, length, words cut in half and faces cut by the picture. What is found is shown beside the download, and never stops it.
  - Schema: migration 0011, new steps of a run and a column `checks` in `edit_runs` and `render_jobs`. Env: none. The Modal worker must be deployed again, if one is used, because it now draws stills.
- [x] **S8 Models, Whisper and a wider chat.** The user picks from a list of models before an edit. Whisper can write down the speech on the own computer, free. The chat can add, redo and remove graphics, change the style, format and view of the video, and keep lasting rules ("never use emojis"). Check with `pnpm exec vitest run tests/chat-edits.test.ts tests/api-provider.test.ts tests/anthropic-provider.test.ts tests/whisper.test.ts tests/run.test.ts packages/editorial`.
  - Models: `LLM_MODELS` lists 1 to 12 of them, from Google, OpenRouter, Cerebras, Groq, Sarvam, OpenAI, Anthropic, any OpenAI-compatible server or the local command. `LLM_VISION` says whether the model of `LLM_PROVIDER` can see. Anthropic is called with plain fetch, without a new dependency.
  - Whisper: with the model ggml-small, 5.3% of the words of the raw clip differ from Deepgram. Words start 160 ms apart in the median, 635 ms at the 95th percentile. It took 202 s for 192 s of sound on a busy processor. Deepgram stays the default because its times are closer; Whisper is the free choice. It does not run on Modal, and was not tried on Hindi.
  - Rules: at most 12 for a user, shown and removed in the editor, and given to the model in every plan and chat.
  - An empty page: a third of the graphics opened up to 13 words before the first thing on them. Now a page opens half a second before it, and the speaker stays until then.
  - Files: W/lib/{env,run,edits,check,style-rules,start-client,uploads}.ts, W/lib/llm/{index,api-provider,anthropic-provider,patch,director}.ts, W/db/{schema,style-rules,projects}.ts, A/style-rules/*, W/app/editor/[id]/{Chat,Rules}.tsx, W/app/dashboard/{page,StartBox}.tsx, M/stt/{whisper,provider,index}.ts, M/{env,ingest,process,local-server}.ts, workers/media-worker/scripts/compare-speech.ts, packages/editorial/src/{check,instructions}.ts, E/schema.ts.
  - Schema: migration 0012, a table `style_rules`, any model name in `edit_runs` and whisper as a speech provider. Env: LLM_MODELS, LLM_VISION, LLM_SERVER_URL, LLM_SERVER_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, STT_PROVIDER, WHISPER_MODEL, WHISPER_LANGUAGE, WHISPER_GPU, all optional.
  - Tests: type and style checks, 771 unit tests, 1,349 tests of the whole chain and 12 render tests passed, and 39 of 40 in the browser. The last one, tests/dashboard.spec.ts:41, passed alone. In the full run "Cuts to decide" was still on the page 5 s after "Cut it", while the development server was compiling, which is the likely cause.
  - Open: the chat was tried with a real model, Claude Sonnet through the local command. OpenAI, Anthropic and a server on the own computer were only tested with recorded answers. The same clip has not yet been edited by a second vendor.

### Complete the reference workflows

- [ ] **AE.7 Footage and B-roll.** Extend M analysis and the verified asset flow to muted clips, shot and face bounds, safe crops and optional bounded vision through the provider. Run `pnpm exec playwright test tests/broll.spec.ts` for missing assets, corner placement, text-only fallback, URL renewal and frozen downloads.
- [ ] **AE.8 Motion and mix.** Add linked grids, tables, drawn paths, card sequences and callbacks. Add measured reversible dialogue cleanup and event-based cue levels. Recreate the storytelling patterns with original data and assets. Run `pnpm exec playwright test tests/motion.spec.ts tests/parity.spec.ts` and listen on headphones.
- [ ] **AE.9 Depth and quality review.** Test a frame-driven 3D workspace and subject masks against the flat treatment. Ship only treatments that improve comprehension and pass browser and worker checks. Compare three original shorts across configured providers with the review rubric in docs/auto-edit.md. Run `pnpm exec playwright test tests/motion.spec.ts tests/player.spec.ts`, document visual and cost findings and close the outstanding Layer 4 release checks.

## How to run a ticket

Read AGENTS.md, SPEC.md, this plan and git status first. Work in order, one unchecked row per session. Use SPEC.md for contracts and AGENTS.md for engineering rules. All commands run from the repository root. Each row includes its test file in the command. Create or edit it alongside the named files. Brace lists expand to individual paths. W = apps/web/src, A = apps/web/src/app/api, E = packages/edl/src, R = packages/remotion/src, M = workers/media-worker/src. Include the owning package.json and root pnpm-lock.yaml when dependencies change.

Every row requires its command plus **pnpm typecheck** and **pnpm test**. Only check it off after assertions pass. Record exact files, schema/env deltas and any remaining manual checks here. Default tests run offline with fixtures. Explicit live tests must fail on missing configuration and use isolated test data. Never commit secrets. The commands below are future acceptance tests, not results.

## Layer 0 · Workspace and deterministic contracts

- [x] **0.1 Bootstrap.** Create package.json, pnpm-workspace.yaml, pnpm-lock.yaml, tsconfig.base.json, vitest.config.ts, .gitignore, {apps/web,workers/media-worker,packages/edl,packages/remotion}/{package.json,tsconfig.json}, apps/web/{next.config.ts,postcss.config.ts,src/app/layout.tsx,src/app/page.tsx,src/app/globals.css}. Pin Node 22, pnpm, matching Remotion packages, strict TS and checked worker JS. Wire root test, typecheck and Playwright scripts. DoD — `pnpm exec vitest run tests/workspace.test.ts` finds four packages, browser-safe shared imports and only Zod in EDL runtime dependencies.
  - Files: all files named above, plus tsconfig.json (root tests, scripts and config), .gitattributes (LF endings), tests/workspace.test.ts, and one placeholder each in packages/edl/src/index.ts, packages/remotion/src/index.ts and workers/media-worker/src/index.ts so every package type-checks.
  - Pins: Node >=22.19 <23 (Wrangler's minimum), pnpm 10.34.10, TypeScript 6.0.3 (7.x drops the compiler API that Next's build check uses), Remotion 4.0.551 through the pnpm catalog.
  - Convention: package tests live in packages/*/tests per SPEC.md §3. `vitest run tests/x.test.ts` matches them from the root. `*.live.test.*` files run only when named in the command.
  - Schema/env changes: none.
- [x] **0.2 Local environment.** Create .env.example, apps/web/{open-next.config.ts,wrangler.jsonc}, W/lib/env.ts, M/env.ts, scripts/doctor.ts, docs/local.md. Validate per-process settings at startup. Document test Neon, R2 and vendor credential provisioning, local CA, Node, pnpm, FFmpeg and WSL prerequisites. DoD — `node scripts/doctor.ts` reports versions, writable temp path and missing settings without printing secrets.
  - Files: all files named above, plus apps/web/src/instrumentation.ts (runs web validation at startup), apps/web/next.config.ts (loads root .env.local, fixes the workspace root), tests/env.test.ts, package.json, apps/web/package.json, pnpm-lock.yaml. Removed the worker placeholder src/index.ts.
  - Env added: APP_ORIGIN (web, required), FFMPEG_PATH and FFPROBE_PATH (worker, optional). docs/local.md fixes the names of later settings.
  - Per the CLAUDE.md override, no local CA is documented and HTTPS is required for APP_ORIGIN only in production.
  - Manual check: run `node scripts/doctor.ts` in PowerShell. Its Windows pnpm and WSL lookups were not run on Windows.
- [x] **0.3 Source contracts.** Create E/{schema,index}.ts. Define strict EDL, analysis, transcript and operation schemas including manual cuts and timing provenance. DoD — `pnpm exec vitest run tests/schema.test.ts` rejects extra keys, bad bounds, duplicate IDs and guessed timestamps, preserves omitted style fields.
  - Files: packages/edl/src/{schema,index}.ts, packages/edl/tests/schema.test.ts.
  - Schema notes: AnalysisSchema is {sourceDurationMs, silences}. TranscriptInputWordSchema is the only contract with nullable times. TranscriptSchema holds repaired words with IDs. EdlV1 also rejects duplicate IDs, overlapping words or keeps, times past the source and dangling anchors. Word ID lists are capped at 2000 per operation.
  - Raw vendor JSON is not part of TranscriptSchema. Store it separately in projects.transcriptRawJson.
  - Env changes: none.
- [x] **0.4 Timestamp repair.** Create E/normalize.ts. DoD — `pnpm exec vitest run tests/normalize.test.ts` covers overlapping measured words, one-sided nulls, odd gaps, leading/trailing runs, all-null failure, empty input and null confidence.
  - Files: packages/edl/src/normalize.ts, packages/edl/src/index.ts, packages/edl/tests/normalize.test.ts.
  - normalizeWords(words, sourceDurationMs) returns {ok, words} or {ok: false, error: {code, wordIndex, message}}. Codes: invalid_input, no_timing, contradictory_anchors, insufficient_time. It assigns IDs w_0001 onward by position.
  - For 1.10 and 1.11: adapters must clamp a last word that ends a few ms past the measured duration. The repair step rejects times outside the source.
  - Schema/env changes: none.
- [x] **0.5 Frame schedule.** Create E/timeline.ts. DoD — `pnpm exec vitest run tests/timeline.test.ts` checks start, exclusive end, EOF, removed time, subframe gaps, reverse lookup and 100 joins against explicit source frame IDs.
  - Files: packages/edl/src/timeline.ts, packages/edl/src/index.ts, packages/edl/tests/timeline.test.ts.
  - buildSchedule(keepSegments) returns {ranges, durationInFrames}. Each range lists the exact keeps inside it, which 2.1 needs to silence cuts too short to remove a frame.
  - For 2.x: use mapOutputFrameToSourceFrame for exact seeks. mapOutputFrameToSourceMs returns whole milliseconds, so it can be one frame early when a keep ends within 1 ms of a frame start.
  - Schema/env changes: none.
- [x] **0.6 Initial compile.** Create E/compiler.ts. DoD — `pnpm exec vitest run tests/compiler.test.ts` checks the §7.3 um fixture, uh overlapping silence, 150 ms detection and adjustable filtering, protected interpolations, initial hook, empty and all-silent media.
  - Files: packages/edl/src/compiler.ts, packages/edl/src/{index,schema}.ts (adds the DEFAULT_PADDING_MS constant), packages/edl/tests/compiler.test.ts.
  - compileInitialEdl(words, analysis) builds v1. deriveKeepSegments(inputs) is the one §7.3 implementation and is shared with the reducer.
  - Interpretations of §7.3: padding does not apply at the source edges and stops at a deleted filler, so no sliver of silence remains beside it. If silence alone would erase the source, silences are ignored on every recompute, so an all-silent clip stays playable. Vendor words over 64 characters are shortened for captions. Raw evidence is unchanged.
  - Schema/env changes: none.
- [x] **0.7 Patch reducer.** Create E/patcher.ts and update E/index.ts. DoD — `pnpm exec vitest run tests/patcher.test.ts` exercises every op, rejects invalid wordId and nested anchors atomically, preserves manual edits across recompile, restores cuts and rejects zero frames.
  - Files: packages/edl/src/patcher.ts, packages/edl/src/index.ts, packages/edl/tests/patcher.test.ts.
  - Signature: applyPatch(edl, patch, analysis, requestId) returns {ok, edl} or {ok: false, error: {code, operationIndex, reference, message}}. SPEC.md shows three arguments, but §4 also derives added IDs from the request ID, so it is a fourth argument supplied by the route. Routes log error.reference.
  - Added IDs are overlay_{requestId}_{index} and sfx_{requestId}_{index}.
  - Keeps are recomputed once, and only when a patch deletes or restores words or segments or changes the threshold. Other edits leave them unchanged.
  - Schema/env changes: none.
  - Layer 0 offline tickets are complete. 0.8 waits for review and R2 credentials.
- [x] **0.8 Storage gate.** Create infra/r2/{cors.json,lifecycle.json}, W/lib/r2.ts and docs/storage.md. Add typed R2 settings to W/lib/env.ts and .env.example. Apply policies to test bucket. DoD — `pnpm exec vitest run tests/r2.live.test.ts` proves PUT, preflight, size/type mismatch rejection, denied origin, HEAD, 206 and the expiry rule on raw and derived inputs. Block direct upload if exact size cannot be enforced.
  - Status: the user ran the DoD command on the real bucket on 2026-12-23 and all 11 tests passed. R2 rejects a wrong size, a wrong type and a chunked body, so 1.6 can use direct presigned PUT.
  - Live test usage: the account is on R2's free plan. Do not run tests/r2.live.test.ts routinely. See docs/storage.md for when it is needed, and ask the user first.
  - Changed by request: a Node/fetch check replaces the Playwright setup. playwright.config.ts and tests/fixtures/origin.html are not created here, so ticket 1.14 or the first Playwright ticket must add the config. A real browser upload is first tested in 1.14.
  - Files: those named above, plus apps/web/package.json, pnpm-lock.yaml (aws4fetch 1.0.20), scripts/doctor.ts, docs/local.md, tests/{env,r2,r2.live}.test.ts, and SPEC.md §6.2 (CORS origin is http://localhost:3000).
  - Env added, all required by the web app: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET.
  - Convention: worker-made inputs go under derived/, which expires with raw/. Exports must use another prefix.
  - Also fixed: the 0.2 doctor test no longer fails on an unsupported Node version, where the doctor correctly exits with code 1.

## Layer 1 · Identity, uploads and ingest

- [x] **1.1 Data model.** Create apps/web/drizzle.config.ts, W/db/{client.ts,schema.ts,migrations/0000_core.sql}. Include SPEC.md §5 including the inactive ledger. Add DATABASE_URL to W/lib/env.ts and .env.example. DoD — `pnpm exec vitest run tests/db.live.test.ts` applies migration to empty Neon branch and rejects duplicate revisions, cross-project heads and owner mismatches.
  - Status: the DoD command passed on the Neon test branch on 2026-12-23, 14 of 14. The migration is applied there. It keeps no rows. Like the R2 check, ask the user before running it, and only after a migration changes.
  - Files: those named above, plus apps/web/src/db/migrations/meta/{_journal,0000_snapshot}.json, apps/web/tests/{constraints,db.test,db.live.test}.ts, apps/web/{package.json,tsconfig.json}, pnpm-lock.yaml, scripts/doctor.ts, docs/local.md, tests/env.test.ts.
  - Added: drizzle-orm 0.45.4, @neondatabase/serverless 1.2.2, and for development drizzle-kit 0.31.11 and @electric-sql/pglite 0.6.4.
  - Convention: database tests live in apps/web/tests, where Drizzle resolves. db.test.ts runs the same constraint checks offline on PGlite, as part of pnpm test. Put new constraint checks in constraints.ts so both use them.
  - Schema: 9 tables per SPEC.md §5. Fixed-value columns are text with CHECK constraints. Foreign keys never cascade, so deleting a project must first clear its head and children. Never edit 0000_core.sql now that it is applied. Later migrations come from db:generate, or drizzle-kit generate --custom for functions.
  - Migrations apply over a short WebSocket so each run is atomic. The app itself uses only the HTTP driver, through getDb().
  - Env added, required by the web app: DATABASE_URL.
- [x] **1.2 Access boundary.** Create W/lib/{auth,cookies,origin}.ts and W/app/.well-known/jwks.json/route.ts. Add issuer, audience, origin, active kid and signing/verification keys to W/lib/env.ts and .env.example. DoD — `pnpm exec vitest run tests/access.test.ts` checks required claims, pinned ES256, rotation overlap, private key exclusion, cookie flags and missing/null/foreign Origin.
  - Files: those named above, plus W/lib/http.ts, scripts/auth-keys.ts, apps/web/tests/{access.test,fixtures}.ts, tests/env.test.ts, vitest.config.ts (the @/ alias), apps/web/{package.json,tsconfig.json}, pnpm-lock.yaml (jose 6.3.1), docs/local.md.
  - Routes: wrap handlers in respond(), which turns an HttpError into JSON {error: code}. State-changing routes call requireOrigin first. Protected routes call requireAuth(request, env).
  - Cookies: rc_access on /, rc_refresh on /api/auth. Secure only in production, per CLAUDE.md. Add new cookies to the PATHS table so clearing always matches.
  - Env added, required by the web app: JWT_ISSUER, JWT_AUDIENCE, JWT_ACTIVE_KID, JWT_PRIVATE_KEY, JWT_PUBLIC_KEYS. `node scripts/auth-keys.ts` creates them. docs/local.md has the rotation steps.
  - Trap: TypeScript's ** skips dot folders, so tsconfig names src/app/.well-known explicitly.
- [x] **1.3 Session rotation.** Create W/db/migrations/0001_rotate.sql, W/lib/refresh.ts, A/auth/{refresh,logout}/route.ts and W/lib/session-client.ts. DoD — `pnpm exec vitest run tests/refresh.live.test.ts` races two requests, confirms one successor then committed family revocation, tests independent families, absolute expiry, tab serialization and logout.
  - Status: the DoD command passed on the Neon test branch on 2026-12-23, 9 of 9, and the 1.1 check passed again, 14 of 14. Migration 0001 is applied there.
  - Files: those named above, plus W/db/migrations/meta/_journal.json and 0001_snapshot.json, apps/web/tests/{sessions,pglite,neon,refresh.test,refresh.live.test,db.live.test}.ts.
  - Schema: functions rotate_refresh_token(hash, new_hash) and revoke_refresh_family(hash). Both take a transaction lock on familyId, then read again. No table changes.
  - refresh.test.ts runs the same checks offline on PGlite, which has one connection. Only the live test proves the locking, so run it once when either function changes, after asking the user.
  - Run live database tests with --no-file-parallelism when naming more than one, because each applies the migrations.
  - Browser code must use sessionClient() for refresh, logout and API calls. A second refresh path would bypass the tab lock and could end sessions.
  - Env changes: none.
- [x] **1.4 Google login.** Create W/lib/{google,rate-limit}.ts, A/auth/google/{route.ts,callback/route.ts}, W/app/(auth)/login/page.tsx and W/app/dashboard/page.tsx. Add Google client settings and cookie encryption secret to W/lib/env.ts and .env.example. DoD — `pnpm exec vitest run tests/google.test.ts` rejects reused state, wrong verifier/nonce, invalid issuer/audience, email collisions and anonymous dashboard requests. Manually sign in and out on local HTTPS.
  - Status: 22 of 22 DoD tests pass, and on 2026-12-23 the user signed in and out with a real Google account on http://localhost:3000 (CLAUDE.md replaces local HTTPS).
  - Files: those named above, plus W/lib/{page-auth,cookies,refresh}.ts, W/app/(auth)/login/ResumeSession.tsx, W/app/dashboard/SignOut.tsx, apps/web/tests/{google.test,access.test,fixtures,sessions}.ts, tests/env.test.ts, scripts/{auth-keys,doctor}.ts, docs/local.md.
  - Limits per address and ten minutes: 30 login starts, 300 refreshes. For later routes: takeToken(db, bucket, limit). The address comes only from cf-connecting-ip, so any host other than Cloudflare needs its own trusted source.
  - Pages: server pages call getPageUserId() and redirect to /login?resume, which renews the session if the refresh cookie is still valid. The dashboard is a placeholder until 1.6.
  - Schema changes: none. Env added, required by the web app: AUTH_COOKIE_SECRET (created by scripts/auth-keys.ts), GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
- [ ] **1.5 Password boundary.** Create A/auth/{register,login}/route.ts, W/lib/password.ts and W/app/(auth)/signup/page.tsx. Edit login page, W/lib/env.ts and .env.example for default-off paid setting. DoD — `pnpm exec vitest run tests/password.test.ts` proves Free never invokes a KDF, paid fixture verifies salted hashes, throttles failures and issues identical cookies. Keep disabled until paid CPU measurement passes.
- [x] **1.6 Upload API.** Create A/uploads/presign/route.ts, W/db/projects.ts and W/app/dashboard/Upload.tsx. Edit dashboard page. DoD — `pnpm exec vitest run tests/upload.test.ts` checks UUID keys, exact byte ceiling, bad extensions, owner scope, Origin, expired signatures and upload failure recovery.
  - Status: 22 of 22 DoD tests pass. The dashboard was checked in a browser with a simulated transfer. On 2026-12-23 the user uploaded a real video from the browser to the R2 test bucket.
  - Files: those named above, plus W/lib/{uploads,upload-rules,upload-client,http}.ts, apps/web/tests/{upload,google}.test.ts.
  - POST /api/uploads/presign takes {filename, contentLength, projectId?} and returns {projectId, uploadUrl, contentType}. The PUT must send exactly that contentType. A retry passes projectId and gets a new URL for the same project and key. Any mismatch is 404. Limit: 30 per user and ten minutes.
  - The 60-second check in the browser is a convenience only. Files whose duration it cannot read still upload, so 1.8 must enforce it.
  - For 1.13: a project stays "uploading" after its PUT succeeds, because only a HEAD can prove the file arrived. A URL stays valid for ten minutes, so the object can still be replaced until then. Bind ingest to the ETag. Abandoned uploads leave a project row and need a cleanup or delete action.
  - Every query in W/db/projects.ts filters by userId. Validate JSON bodies with readJson.
  - Schema/env changes: none.
- [x] **1.7 Signed local transport.** Create W/lib/{worker,webhook,telemetry}.ts, M/{local-server,transport}.ts, scripts/dev.ts. Edit root package.json, both env modules and .env.example for origins, deadlines and independent MAC keys. DoD — `pnpm exec vitest run tests/transport.test.ts` starts loopback handler, verifies 202, rejects stale or modified payloads before DB access and denies unapproved callbacks. Run `pnpm dev` in PowerShell from a path containing spaces.
  - Status: 18 of 18 DoD tests pass. `pnpm dev` was run in PowerShell from a path with a space: both processes started, and ending one stopped the other. Ctrl+C was not automated.
  - Files: those named above, plus apps/web/tests/{transport.test,telemetry.test,fixtures,access.test,google.test}.ts, tests/env.test.ts, scripts/auth-keys.ts, docs/local.md, W/lib/google.ts (redirect: "manual", because Workers do not support "error").
  - Format: HMAC-SHA256 over "reelchemy-v1", timestamp, method, path and job ID, one per line, then the exact body. Headers: x-worker-job, x-worker-timestamp, x-worker-signature. Five minutes of clock skew. W/lib/webhook.ts and M/transport.ts both implement it, so change them together.
  - Web: dispatchJob(env, {kind, jobId, deadline, input}) throws DispatchError with a code for telemetry. Webhook routes call readWorkerEvent(request, env, schema) before any query. recordPipelineRun keeps the first result per stage and attempt.
  - Worker: pass handlers to createWorkerServer in local-server.ts. A handler gets (job, {signal, send}) and must send its own success or failure event. Until 1.12 the worker answers 501.
  - A worker remembers accepted messages only while it runs. Webhooks must therefore still accept duplicate events safely.
  - For 1.8: allowlist the storage host before downloading job URLs, and give FFmpeg a minimal environment, because the worker process holds every value from .env.local.
  - Schema changes: none. Env added: WORKER_DISPATCH_KEY and WORKER_CALLBACK_KEY (web and worker), WORKER_ORIGIN and INGEST_DEADLINE_SECONDS (web), WORKER_PORT and APP_ORIGIN (worker).
- [x] **1.8 Media safety.** Create M/{probe,process,download}.ts and tests/fixtures/media.ts. DoD — `pnpm exec vitest run tests/probe.test.ts` checks actual bytes, ETag race, malformed streams, missing audio, 60/61/65/66 s, misleading metadata, shell metacharacters, timeout and temp cleanup before STT.
  - Status: the DoD tests pass on Windows with FFmpeg 9.1. `pnpm test` now needs FFmpeg and FFprobe on PATH, or FFMPEG_PATH and FFPROBE_PATH set in the shell.
  - Files: those named above, plus M/env.ts, tests/{probe,env}.test.ts, apps/web/tests/transport.test.ts, docs/local.md.
  - For 1.12, in this order: withJobDirectory(work), downloadSource(source, file, {allowedPrefix: rawStoragePrefix(env), signal}), then probeMedia(env, file, {signal}). Errors are ProcessError, DownloadError or MediaError, each with a code. Only a MediaError means the file itself is bad. The download URL must be signed with if-match.
  - Duration comes from decoded frames, so false metadata has no effect. Audio ending up to 100 ms after the picture is codec padding and is not counted, so 1.9 must trim it. The limit is exactly 60000 ms, so a phone clip of 60.03 s is refused.
  - Limits: 4K in either orientation and 14400 frames. Decoding stops at 66 s or 180 s of work. FFmpeg may open only local MP4, MOV and WebM files (SAFE_INPUT), and runs without the worker's secrets. Use SAFE_INPUT and runProcess in 1.9 too.
  - Schema changes: none. Env changed: the worker now requires R2_ACCOUNT_ID and R2_BUCKET, to know which storage address is allowed. It has no R2 keys.
- [x] **1.9 Canonical media.** Create M/{master,analysis}.ts. DoD — `pnpm exec vitest run tests/media.test.ts` verifies rotated MOV, VFR WebM and delayed audio produce aligned CFR master, PCM sidecar, WAV, short pauses and trailing silence.
  - Status: the DoD tests pass on Windows with FFmpeg 9.1.
  - Files: M/{master,analysis}.ts, tests/media.test.ts, tests/fixtures/media.ts. Fixed along the way: M/probe.ts ignored sound that went on after the picture, and M/local-server.ts could reset the connection instead of answering 413.
  - For 1.12: createMaster(env, file, info, directory, {signal}) returns {masterFile, audioFile, speechFile, frames}. Then analyzeAudio(env, audioFile, durationMs, {signal}) returns the Analysis to store. Send speechFile to STT.
  - All three files start together and last exactly durationMs. The master has ceil(durationMs * 30 / 1000) frames, the same rounding as buildSchedule. audio.wav has 48 stereo samples per ms, about 11.5 MB for 60 s. speech.wav is 16 kHz mono.
  - The master has no sound, so the player and the export must both use audio.wav. It has a keyframe every 15 frames and no B-frames. Large pictures shrink until they just cover 1080x1920, so a landscape clip stays wide and 2.2 decides how to crop it.
  - Known gap: HDR phone video is converted without tone mapping, so its colors can look flat. Check this with a real HDR clip in 1.14.
  - FFmpeg trap: -frames:v also ends the other streams of the same output. Limit frames with a trim filter, or use separate outputs as createMaster does.
  - Schema/env changes: none.
- [x] **1.10 Deepgram adapter.** Create M/stt/{index,deepgram}.ts and tests/fixtures/deepgram.json. Edit M/env.ts and .env.example for provider and Deepgram key. DoD — `pnpm exec vitest run tests/deepgram.test.ts` verifies Nova-3 flags, one alternative, punctuation, filler classification, stable IDs and malformed response handling.
  - Status: the DoD tests pass offline. tests/fixtures/deepgram.json is a hand-written sample in the documented format, not a recorded answer. The first real call is in 1.14 and uses credit, so ask the user first.
  - Files: those named above, plus M/stt/provider.ts (contract, SttError, requestJson, toTimes), tests/deepgram.test.ts, tests/env.test.ts, scripts/doctor.ts, docs/local.md.
  - transcribe(env, provider, {wav, durationMs, mode, signal, jobId}) returns {transcript, raw}. The words are already repaired and have IDs. Store raw in transcriptRawJson and never return it to a browser. Failures are SttError with a code.
  - Calls are never retried automatically, because a failed call may already be billed.
  - A word that starts more than 250 ms past the measured end makes the answer invalid. An end past it is always trimmed: on a real clip that stopped mid-sentence, Deepgram ended the last word 1.3 s after the video.
  - For 1.11: write M/stt/sarvam.ts as an SttProvider, add it to PROVIDERS in index.ts, and use requestJson and toTimes. Map the stored mode "default" to "transcribe" there.
  - Deepgram documents filler words for English only.
  - Schema changes: none. Env added: DEEPGRAM_API_KEY (worker, optional). There is no provider setting, because projects.sttProvider already names the provider for each job. Without a key the job fails with not_configured.
- [x] **1.11 Sarvam adapter.** Create M/stt/{sarvam,batch}.ts and tests/fixtures/sarvam.json. Edit M/stt/index.ts, M/env.ts and .env.example for Sarvam key/mode. DoD — `pnpm exec vitest run tests/sarvam.test.ts` checks 30 s REST, longer Batch, job reuse, polling timeout, null repair, no double offsets and invalid modes.
  - Status: the DoD tests pass offline. Request and answer formats come from Sarvam's published API description and official client, read on 2026-12-23. tests/fixtures/sarvam.json is a hand-written sample. The first real call is in 1.14 and uses credit, so ask the user first.
  - Files: those named above, plus M/stt/{provider,deepgram}.ts (shared requestText and isFiller), tests/{sarvam,env}.test.ts, docs/local.md.
  - Clips up to 30000 ms use one REST call. Longer ones use one Batch job, and its ID becomes providerRequestId.
  - For 1.12: transcribe also takes batchId and onBatchId. onBatchId must send the ID to the web app and resolve only once it is saved, because the paid job starts right after it. If it throws, the job never starts.
  - For 1.13: store that ID in projects.providerJobId and pass it back as batchId on a retry. A failed or unknown job is replaced by a new one. A finished job with an unusable result is read again, not replaced, so clear the ID to force a new, paid job. Also clear it if the source file, provider or mode changes.
  - Polling waits 2 s at first, grows to 15 s and gives up after 10 minutes. The 15 minute ingest deadline must also cover download and conversion, so keep it longer than that.
  - Only status checks are repeated after a passing error. Every other call is made once.
  - The language is detected automatically. Sarvam gives no word confidence. Only its verbatim mode is documented to keep filler words, so the default mode may leave none to remove. The mode "translate" is refused because it has no word times.
  - Check in 1.14: that the "Accepted" state means "not started", and that the upload to Sarvam's storage accepts our headers. The documentation does not state either.
  - Schema changes: none. Env added: SARVAM_API_KEY (worker, optional). The mode comes from projects.sttMode, so it has no setting.
- [x] **1.12 Worker orchestration.** Create M/ingest.ts and edit M/local-server.ts. DoD — `pnpm exec vitest run tests/ingest-worker.test.ts` verifies probe before billing, adapter-only calls, immutable output keys, batch ID callback, signed success/error and cleanup on abort.
  - Status: the DoD tests pass on Windows with FFmpeg 9.1. They run whole jobs through the real worker server with stand-ins for R2, the speech providers and the web app.
  - Files: M/ingest.ts, M/upload.ts (new, writes results to R2), M/local-server.ts, tests/ingest-worker.test.ts, docs/storage.md.
  - Order: download, probe, master, analysis, store both files, then transcribe. Nothing is billed until everything free has worked.
  - For 1.13, dispatchJob input: {projectId, source: {url, etag, bytes}, outputs: {masterUrl, audioUrl}, stt: {provider, mode, batchId}}. batchId is projects.providerJobId or null. The source URL must be signed with if-match, for raw/{userId}/{projectId}.{ext}.
  - For 1.13, output URLs: sign a PUT for derived/{projectId}/{jobId}/master.mp4 (video/mp4) and audio.wav (audio/wav), each with the headers content-type and "if-none-match": "*". The size is not known yet, so it cannot be signed. The URLs must outlive the ingest deadline. The webhook must compute both keys itself and compare them with the event.
  - For 1.13, events: {type: "batch", batchId}, {type: "succeeded", latencyMs, durationMs, frames, playbackKey, audioKey, analysis, transcript, transcriptRaw} and {type: "failed", latencyMs, errorCode}. All include jobId. The first succeeded or failed is final, because a failed event can follow a succeeded one whose answer got lost.
  - Answer a batch event with 2xx only after providerJobId is saved. Any other answer stops the job before it is billed.
  - errorCode is a prefix plus the code of the failing step: media_, download_, process_, upload_, stt_ or ingest_. Only media_ means the user must choose another file.
  - Check in 1.14: that real R2 accepts the signed if-none-match PUT. Cloudflare documents it, but tests/r2.live.test.ts does not cover it.
  - Known gap: the worker has no limit on jobs running at once.
  - Schema/env changes: none.
- [x] **1.13 Ingest lifecycle.** Create A/projects/[id]/{ingest/route.ts,route.ts}, A/webhooks/worker/ingest/route.ts and W/db/migrations/0002_ingest.sql. Edit W/db/projects.ts and dashboard Upload.tsx. DoD — `pnpm exec vitest run tests/ingest-db.live.test.ts` proves owner-only dispatch, single v1 and terminal run on duplicate callback, stale attempt rejection, timeout, 410 expiry and renewable playback URLs.
  - Status: the DoD test passed on the Neon test branch on 2026-12-23 (8 of 8), which also applied migration 0002 there. The same checks run offline in ingest-db.test.ts.
  - Files: those named above, plus W/lib/{ingest,project-view,ingest-client,upload-client}.ts, W/app/dashboard/{ProjectStatus,page}.tsx, W/db/migrations/meta/{_journal,0002_snapshot}.json, apps/web/tests/{ingest,ingest-db.test,ingest-db.live.test,upload.test}.ts, docs/local.md.
  - Flow: after the upload the browser calls POST /api/projects/[id]/ingest, then the dashboard reads GET /api/projects/[id] every 3 s. That read also fails an attempt whose deadline has passed.
  - Database: fail_ingest and complete_ingest lock the project row, so the first ending of an attempt wins. Version 1, the evidence, the ready status and the pipeline run are saved together or not at all.
  - Webhook answers: 200 recorded or duplicate, 409 for an attempt that is over, 400 for a result that does not fit the project.
  - projects.errorMessage holds a code, not a sentence. W/lib/ingest-client.ts turns codes into messages. Add new codes there.
  - The ingest body may be {} or {sttProvider, sttMode}. The choice is stored. There is no control for it in the dashboard, so 1.14 must send it by API or add one.
  - Files expire 7 days after the upload. GET then answers 410 for a ready project. 4.x must decide whether finished exports stay available after that.
  - For 2.x: GET returns current {versionId, edl}, versions, media {masterUrl, audioUrl, expiresAt} and latestRender. Read it again to renew the URLs. ProjectView in W/lib/project-view.ts is its type. It does not include the silences.
  - Schema changes: 0002_ingest.sql adds two functions and no columns. Env changes: none.
- [x] **1.14 End-to-end ingest.** Create tests/fixtures/speech.md and update docs/local.md with consented fixture paths. DoD — `pnpm exec playwright test tests/ingest.live.spec.ts` uploads a 45 s MP4 through each provider, checks ready status, timed captions, stored analysis and one run per job. Confirm second account cannot access either project.

  - Status: passed live on 2026-12-23 with real Neon, R2, Deepgram (Nova-3) and Sarvam (Batch, verbatim). The two providers passed in separate runs. In the first run a bug in Upload.tsx cancelled the second upload before Sarvam was called. After the fix only the Sarvam half was run again. Ask the user before any further live run.
  - Fixed: Upload.tsx ignored a file chosen before the page had loaded, and in development could cancel one chosen just after. An offline test covers both.
  - Confirmed live: R2 accepts the signed if-none-match PUT, and Sarvam's storage accepts our upload headers. Not confirmed: that Sarvam's "Accepted" state means "not started", which matters only when a retry continues a batch.
  - Files: tests/ingest.live.spec.ts, playwright.config.ts (live), playwright.offline.config.ts, tests/fixtures/{speech.md,speech.ts,make-speech.ts,stand-in.ts,offline-fetch.ts}, apps/web/tests/{drizzle,ingest-db.test}.ts, W/app/dashboard/Upload.tsx, W/lib/ingest-client.ts (message for a missing FFmpeg), .gitignore, docs/local.md.
  - Run it for free with `pnpm exec playwright test -c playwright.offline.config.ts`. Do this after changes to upload, ingest or the dashboard.
  - The clip is made with a Windows voice by make-speech.ts and is not in git. A real voice, a real phone clip and HDR are not covered by it.
  - The test creates its own two users and session cookies, so no second Google account is needed. Google sign-in itself is not covered.
  - The dashboard has no control for the speech provider or mode. The test changes the request instead, so users always get Deepgram for now.
  - Schema/env changes: none.

## Layer 2 · Shared composition and manual studio

- [x] **2.1 PCM joins.** Create R/{splice,audio-track}.ts. DoD — `pnpm exec vitest run tests/splice.test.ts` compares PCM endpoints, excluded samples, very short spans, constant tone and exact 1600 samples/frame with no cumulative loss.
  - Status: the DoD tests pass. Also tried once on a real ingest audio.wav: FFmpeg decodes the result to identical samples. Nobody has listened to it yet. That happens in 2.5 and 4.4.
  - Files: packages/remotion/src/{splice,audio-track,index}.ts, packages/remotion/tests/splice.test.ts.
  - buildAudioTrack(sourceWav, keepSegments) turns the ingest audio.wav into one WAV that starts at output frame 0. Use it as the only soundtrack, in the browser and the worker. It depends only on keepSegments, so rebuild it only when they change.
  - Each join fades to zero for 5 ms on both sides. The start and end of the whole output are not faded, as SPEC.md §7.4 asks for internal joins only. A cut too short to remove a frame is still silenced.
  - For 2.5: it runs on the main thread. A minute of stereo makes about 11 MB, so keep one blob URL and revoke the previous one.
  - Schema/env changes: none.
- [x] **2.2 Shared video.** Create R/{Root.tsx,TalkingHeadComp.tsx,entry.ts,index.ts}. DoD — `pnpm exec vitest run tests/composition.test.ts` checks metadata, muted source ranges, one continuous soundtrack and cut-prefix positions against timeline fixtures.
  - Status: the DoD tests pass. Also tried once in the real Player in Chrome with a frame-numbered clip, tall and wide: 33 settled seeks around every cut each showed the exact frame. No whole export has been rendered yet, because that needs @remotion/bundler (Layer 4). Remotion's export frame reader alone returned the right frame for all 300 frames tried.
  - Files: packages/remotion/src/{TalkingHeadComp.tsx,Root.tsx,entry.ts,index.ts}, packages/remotion/tests/composition.test.ts, and packages/remotion/package.json.
  - TalkingHeadComp takes {edl, videoUrl, audioUrl}. audioUrl is the WAV from buildAudioTrack for the same edl. getVideoMetadata(edl) gives the Player its length, fps and size.
  - Node cannot load .tsx, so the worker must import "@reelchemy/remotion/audio-track", not the package root. The bundle entry is "@reelchemy/remotion/entry" and the composition id is TalkingHead.
  - The picture is cropped evenly to fill 9:16, so a wide clip keeps only its middle third. There is no control to move the crop.
  - Each part aims 0.01 frame inside its first source frame. Chrome rounds a seek down to the microsecond, and exact starts showed the previous, sometimes removed, frame.
  - The video uses durationInFrames, because Remotion now marks trimAfter (named in SPEC.md §7.4) as deprecated. The played range is the same.
  - For 2.5: in uninterrupted local playback the picture ran up to 3 or 4 frames ahead of the playhead in some runs, and 0 to 1 in others. The sound stayed within 4. Not measured with a cold or slow network.
  - Schema/env changes: none.
- [x] **2.3 Captions.** Create R/captions/{BoldPop,HighlightBox,MinimalClean,CaptionLayer}.tsx and edit R/TalkingHeadComp.tsx. DoD — `pnpm exec vitest run tests/captions.test.tsx` verifies breaks at cuts, emphasis, color, word boundaries and all presets on mixed-script text.
  - Status: the DoD tests pass. Also drawn once in Chrome in all three presets with English, Hindi, Tamil and Telugu words.
  - Files: those named above, plus R/captions/pages.ts (grouping, no React), R/fonts.ts, R/index.ts, E/timeline.ts (placeWord), packages/edl/tests/timeline.test.ts, packages/remotion/package.json, apps/web/package.json, pnpm-workspace.yaml and pnpm-lock.yaml (@types/react-dom moved to the catalog).
  - placeWord(schedule, word) gives a word's output frames, or null if it is deleted or cut. Titles, cues and the transcript must use it too.
  - A page stays up to half a second after its last word, but never past the next page or a cut.
  - No font is bundled. Captions use the fonts of the machine that draws them, so the browser and the export can differ. 4.5 must install Inter and Noto fonts in the container, or a later ticket must bundle one font for both.
  - Schema/env changes: none.
- [x] **2.4 Overlays and cues.** Create R/{overlays/TitleCard.tsx,Cues.tsx}, packages/remotion/public/sfx/{whoosh.wav,pop.wav,ding.wav,thud.wav,LICENSE.md} and scripts/sync-assets.ts. Edit root package.json and R/TalkingHeadComp.tsx. DoD — `pnpm exec vitest run tests/cues.test.tsx` checks identical asset bytes, deleted/restored anchors, gain and EOF clipping.
  - Status: the DoD tests pass. Nobody has listened to the four sounds yet.
  - Files: those named above, plus scripts/{make-sfx,dev}.ts, apps/web/package.json (build copies the sounds first), .gitignore, packages/remotion/{package.json,tsconfig.json,tests/tsconfig.json} (only the tests get Node types), pnpm-lock.yaml.
  - The sounds are made by scripts/make-sfx.ts from math, so no one else holds rights to them.
  - The originals are in packages/remotion/public/sfx. apps/web/public/sfx is a copy that git ignores. For 4.1: bundle with packages/remotion/public as the public folder.
  - Fixed a bug from 2.1: decodeWav read the file header as sound when given a Node Buffer, as the export worker will do. Browsers were not affected.
  - For 2.5: the Player needs a shared audio tag for the soundtrack and each of up to 12 sounds, so numberOfSharedAudioTags must be at least 13.
  - Schema/env changes: none.
- [x] **2.5 Player.** Create W/app/editor/[id]/{page,Studio,Preview}.tsx. DoD — `pnpm exec playwright test tests/player.spec.ts` checks cold and warm playback, repeated seeks within one settled frame, token/URL renewal at same playhead and stale audio URL cleanup.
  - Status: the DoD tests pass offline in Chrome, twice in a row. They read the frame number from the pixels. Not tried yet: real R2, a real phone clip, other browsers, and listening to the result.
  - Files: those named above, plus usePlayer.ts beside them, W/lib/{project-client,playhead}.ts, W/app/dashboard/ProjectStatus.tsx (Edit link), apps/web/tests/studio.test.ts, R/TalkingHeadComp.tsx, packages/remotion/tests/composition.test.ts, tests/{player,ingest.live}.spec.ts, tests/fixtures/{browser,project}.ts, tests/fixtures/numbered.ts, playwright{,.live}.config.ts, docs/local.md.
  - Browser tests now run offline and for free by default: `pnpm exec playwright test`. The paid live run needs `-c playwright.live.config.ts`. playwright.offline.config.ts is gone.
  - For later browser tests: seedProject in tests/fixtures/project.ts makes a ready project with a numbered clip, and shownFrame reads the picture. 4.4 can reuse them instead of a new markers.ts.
  - The editor page itself holds no project data and does not check the session. Studio reads everything through the API, which can renew a session without leaving the page.
  - Media links are renewed five minutes before they end, and once after a media error. The playhead stays.
  - The Player corrects picture or sound once either drifts 0.15 s. With Remotion's 0.45 s the sound sat up to 0.2 s off, and with 0.1 s playback once stalled for four seconds. In both final runs the picture was typically within 1 frame of the playhead and the sound within 1.5 to 4.
  - When the cuts change, movePlayhead keeps the same picture on screen. 2.7 is its first real use, and must also check that the old soundtrack is released then.
  - Remotion prints a note about its license in the console. It is free for individuals and small companies. The owner should confirm that this applies before launch.
  - Schema/env changes: none.
- [x] **2.6 Version store.** Create W/db/{versions.ts,migrations/0003_versions.sql} and A/projects/[id]/edl/{manual,undo,redo}/route.ts. DoD — `pnpm exec vitest run tests/history.live.test.ts` proves atomic append, duplicate request replay, stale 409, owner isolation, multi-undo/redo and branch invalidation.
  - Status: the DoD test passed on the Neon test branch on 2026-12-23 (7 of 7), which also applied migration 0003 there. The same checks run offline in history.test.ts.
  - Files: those named above, plus W/db/{schema,projects}.ts, W/db/migrations/meta/{_journal,0003_snapshot}.json, W/lib/{edits,project-view}.ts, apps/web/tests/{history,history.test,history.live.test}.ts.
  - Bodies: manual takes {requestId, expectedVersionId, patch}, where patch is an EdlPatchResponse. undo and redo take the first two. All answer {current: {versionId, versionNumber, edl}, canUndo, canRedo}, which is always the saved truth.
  - Errors: 409 stale_version or nothing_to_change, 422 with the reducer's code, 410 media_expired, 404 for anything not owned.
  - GET /api/projects/[id] now also returns canUndo and canRedo, versionNumber in current, and a summary for each version.
  - For 3.3: call appendVersion with source "ai_prompt", promptText and model.
  - Undo and redo create no version, so their request IDs are kept on the project, the last 50. Without them a late repeat could move twice.
  - Schema changes: projects.history_request_ids uuid[], and the functions append_version and move_version. Env changes: none.
- [x] **2.7 Manual controls.** Create W/app/editor/[id]/{Transcript,Controls,History}.tsx and edit Studio.tsx. DoD — `pnpm exec playwright test tests/manual.spec.ts` changes text, filler, emphasis, segment, preset, colors and threshold, reloads, restores through history and resolves a stale edit with one canonical EDL.
  - Status: the DoD test passes offline in Chrome (5 of 5). Not tried yet: a real project on Neon and R2, other browsers, a phone screen.
  - Files: those named above, plus W/app/editor/[id]/{Preview.tsx,styles.ts,useDraft.ts}, W/lib/{edit-store,transcript}.ts, apps/web/tests/studio.test.ts, tests/{manual,player}.spec.ts, tests/fixtures/{editor,project}.ts.
  - W/lib/edit-store.ts is the only way the browser changes a project. It sends operations one at a time and shows only what the server saved. A lost answer is repeated once with the same requestId. After a refusal it reloads the project and drops the changes queued behind the refused one. Ticket 3.4 should give it the version that a chat edit saved.
  - useDraft shows a choice at once while it saves. Sliders and colors save after resting 400 ms, so one drag makes one version.
  - Tested: when cuts change, the picture under the playhead stays and only one soundtrack is kept in memory.
  - No manual controls for title cards or sound cues, since no ticket asks for them. The chat adds them in Layer 3, and undo removes them.
  - No schema or env change.

## Layer 3 · Prompt edits

- [x] **3.1 Hosted router.** Create W/lib/llm/{types,index,api-provider}.ts. Edit W/lib/env.ts and .env.example for provider, model and API keys. DoD — `pnpm exec vitest run tests/api-provider.test.ts` inspects Google, OpenRouter, Cerebras, Groq and Sarvam wire fixtures including legacy v1 chat URL, reasoning disabled, output budget, usage, timeout and truncation.
  - Status: the DoD test passes offline. tests/fixtures/llm.ts is written by hand from vendor docs read on 2026-12-23. No vendor has been called yet. The first planned real call is in 3.5 and uses credit, so ask the user first.
  - Files: those named above, plus tests/{api-provider,env}.test.ts, tests/fixtures/llm.ts, docs/local.md, SPEC.md, apps/web/package.json, pnpm-lock.yaml (ai 7, @ai-sdk/openai-compatible 3).
  - Corrected in SPEC.md: Sarvam v1 turns thinking off with reasoning_effort null, not "none".
  - One adapter serves all five vendors through their OpenAI-compatible chat URL. VENDORS in api-provider.ts holds the differences.
  - Limits: 4096 output tokens including thinking, 60 s, no hidden retries. Every vendor gets JSON mode, so the system prompt must contain the word JSON. The answer is not validated here, 3.3 does that.
  - LlmError never holds the prompt, answer, key or vendor message. It keeps the usage of an answer that was cut off or refused, since that is billed. Record it. Unknown counts are null. Only OpenRouter reports a cost.
  - getLlmProvider(env) returns null when no model is set up. 3.3 must answer that clearly.
  - Env added, all optional: LLM_PROVIDER, LLM_MODEL, LLM_REASONING, GEMINI_API_KEY, OPENROUTER_API_KEY, CEREBRAS_API_KEY, GROQ_API_KEY. The web app now also reads SARVAM_API_KEY. Schema changes: none.
- [x] **3.2 Local adapter.** Create workers/media-worker/dev/{local-cli,cli-server}.ts and W/lib/llm/local-client.ts. Edit scripts/dev.ts, W/lib/llm/index.ts, M/env.ts and .env.example for dev guards, executable allowlist and loopback authentication. DoD — `pnpm exec vitest run tests/cli.test.ts` exercises both negative guards, Windows argv, literal hostile prompts, disabled tools, timeout and no production fallback.
  - Status: the DoD test passes offline against a stand-in program. The real Claude Code 2.1.331 was also run on Windows while signed out: it accepts every flag, reports no tools, servers or skills, and its sign-in error arrives as llm_rejected. On 2026-12-23 one signed-in call (haiku, a real 73-word transcript, the operations as JSON Schema in the system prompt) returned a valid patch in 3.9 s that applyPatch accepted: 4696 input and 618 output tokens, 394 of them thinking although it was set to 0. Such calls use the owner's Claude plan, so ask first.
  - Files: those named above, plus W/lib/env.ts, M/process.ts (stdin, folder and environment options), tests/{cli,env}.test.ts, tests/fixtures/fake-cli.ts, docs/local.md, SPEC.md, AGENTS.md (Sarvam null, as in 3.1).
  - Only a native Claude Code is allowed. codex and opencode are refused, because nobody has proven here that all their tools can be turned off.
  - The prompt goes through stdin as JSON with "@" escaped, since "@path" in a prompt attaches a file even without tools. Every answer is refused unless the program itself reports zero tools and MCP servers.
  - The server answers POST /llm, signed like a worker job with WORKER_DISPATCH_KEY. A repeated signature is refused, two calls may run at once, and the program is stopped after 120 s or when the caller leaves.
  - For 3.3: asked for yellow captions, the model made textColor equal to highlightColor, which hides emphasis. The system prompt must tell it to keep the two apart.
  - There is no JSON mode and no exact thinking switch here, so LLM_REASONING is ignored. costUsd is the program's own estimate, not a bill.
  - Env added, all optional: ALLOW_LOCAL_CLI_LLM, LOCAL_CLI_PATH, LOCAL_CLI_PORT. LLM_PROVIDER also accepts local-cli. Schema changes: none.
- [x] **3.3 Patch service.** Create W/lib/llm/patch.ts and A/projects/[id]/edl/prompt/route.ts. Edit W/db/versions.ts and W/lib/telemetry.ts. DoD — `pnpm exec vitest run tests/prompt.test.ts` rejects >500 chars, throttles per user, limits repair to one, rejects invented IDs and stale heads, records success/failure usage without partial writes.
  - Status: the DoD tests pass offline with a stand-in model on an in-process Postgres. On 2026-12-23 one real call with the final prompt (local-cli, haiku, a real 73-word transcript) gave a valid patch on the first try in 4.8 s, with 4440 input and 831 output tokens. Yellow captions now get a white highlight, so emphasis stays visible. Nothing was saved.
  - Files: those named above, plus W/lib/edits.ts (savePromptEdit), apps/web/tests/prompt.test.ts.
  - Body: {requestId, expectedVersionId, prompt} with 1–500 characters. The answer is the edit state plus summary, as for the other edl routes.
  - Errors: 409 stale_version or already_requested, 410 media_expired, 422 with the reducer's code, 422 no_edit with the model's reason in summary, 429 rate_limited, 503 ai_not_configured or llm_limited, 502 or 504 with the llm_* code, 499 llm_cancelled.
  - For 3.4: a new try needs a new requestId. A repeat with the same ID never calls the model again. It gets the saved result, or already_requested while the first is running or after it failed. So edit-store's automatic repeat is safe, but it must then read the project instead of showing an error. Show summary as plain text.
  - Limit: 20 AI edits per user in ten minutes. Everything is checked before the call, since each call costs money.
  - Only a broken format is repaired, once. A wrong ID refuses the whole edit without a repair.
  - One pipeline_runs row per edit, with stage ai_patch and the totals of both calls. estimatedCostUsd is null unless the provider reports it. Prompts are kept in edl_versions.promptText and never logged.
  - Schema and env changes: none.
- [x] **3.4 Tracing and chat.** Create W/lib/llm/tracing.ts and W/app/editor/[id]/Chat.tsx. Edit Studio.tsx, W/lib/llm/patch.ts, W/lib/env.ts and .env.example for Langfuse. DoD — `pnpm exec playwright test tests/chat.spec.ts` shows summary and preview from saved EDL, undoes edit, handles trace outage and asserts redacted spans with retry totals.
  - Status: the DoD test passes offline in Chrome (5 of 5), with stand-ins for the AI and Langfuse. No trace has been sent to a real Langfuse project yet, and no real model has been used through the chat box.
  - Files: those named above, plus W/lib/{edit-store,edits,telemetry,limits}.ts, W/app/editor/[id]/History.tsx, the prompt route, docs/local.md, SPEC.md, playwright.config.ts, tests/chat.spec.ts, tests/manual.spec.ts, tests/fixtures/{stand-in.ts,offline-fetch.ts,editor.ts}, apps/web/tests/{tracing,studio}.test.ts.
  - Env added, optional, all three or none: LANGFUSE_BASE_URL, LANGFUSE_PROJECT_ID, LANGFUSE_SECRET_KEY. Schema changes: none.
  - tracing.ts sends OTLP JSON itself. @langfuse/vercel-ai-sdk was not used: it records prompts and answers by default and misses the local CLI, which does not use the AI SDK. SPEC.md now says so.
  - The tracer receives only counts, codes and IDs, so it cannot leak text. One trace per edit, one session per project. The trace ID is pipeline_runs.attemptId without dashes. Totals are metadata of the first span, since Langfuse would add them to the calls' usage.
  - Traces go out after the response with after() from next/server. For 3.5: check that this also works on workerd.
  - edit-store's ask() waits its turn like any change. It asks again only after a lost answer, with the same requestId, and never pays twice. Messages in the chat are not kept after a reload.
  - Browser tests set the AI's answers and Langfuse's behaviour with PUT /control on the stand-in, and read what both received with GET.
- [x] **3.5 Runtime gate.** Create scripts/check-bundle.ts and update docs/local.md. DoD — `pnpm exec vitest run tests/runtime.live.test.ts` on WSL/Linux builds OpenNext, scans for CLI/media imports, starts workerd preview and exercises authenticated mocked-worker flow plus a live sarvam-105b patch. Record CPU measurements where available. Local timings alone cannot certify Free.
  - Status: passed on Ubuntu in WSL on 2026-12-23, 7 of 7, including one real sarvam-105b edit: valid on the first try in 1.6 s, 1708 input and 123 output tokens, 0 thinking. That call used paid credit, so ask before LIVE_SARVAM=1.
  - Files: those named above, plus tests/{runtime.live,check-bundle}.test.ts, W/lib/llm/no-vercel.ts, apps/web/next.config.ts. Env and schema changes: none. LIVE_SARVAM is read only by the test.
  - The test runs the output of wrangler deploy --dry-run in Miniflare, not `opennextjs-cloudflare preview`, so outside requests can be answered by stand-ins. It is the same workerd and the exact deployment files.
  - Found and fixed: the AI SDK brought @vercel/oidc with execa and cross-spawn into the server code. next.config.ts replaces that package with no-vercel.ts. Its path is relative to apps/web, and a wrong path is ignored without an error, so keep check-bundle in the deployment steps of Layer 6.
  - Size: 1607 KiB compressed of 3072 on Workers Free. after() works in workerd, so traces are sent.
  - Processor time: 10–18 ms per request locally against 10 ms on Workers Free, see docs/local.md. This cannot certify Free. Expect to need Workers Paid, and measure on a real deployment in Layer 6.
  - OpenNext cannot build on Windows without symlink rights. Use a copy in WSL.

## Layer 4 · Frozen export

- [x] **4.1 Local renderer.** Create M/render.ts and workers/media-worker/scripts/bundle.ts. Edit M/local-server.ts and workers/media-worker/package.json. DoD — `pnpm exec vitest run tests/render.test.ts` uses prebundled composition and frozen inputs, probes 1080×1920 H.264/AAC at 30 fps, checks exact frame count, upload failure and cleanup.
  - Status: the DoD tests pass on Windows. Every frame of an exported numbered clip with a cut shows the frame that the schedule names. Not yet tried from the app.
  - Files: those named above, plus M/{draw,job}.ts, M/{ingest,download,transport,process,env}.ts, scripts/dev.ts, tests/render.test.ts, tests/fixtures/{numbered,render-browser}.ts, .env.example, docs/local.md, pnpm-workspace.yaml, pnpm-lock.yaml.
  - Job input besides jobId, kind, callbackUrl and deadline: {projectId, edl, media: {masterUrl, audioUrl}, outputUrl}. All three URLs must be under derived/<projectId>/, and outputUrl must sign exportKey(projectId, jobId) = derived/<projectId>/<jobId>/export.mp4 with If-None-Match: *.
  - Events: {type: "progress", progressPct} (1 to 97, rising, at most one a second), then one {type: "succeeded", latencyMs, outputKey, bytes, frames} or {type: "failed", latencyMs, errorCode}. Answer 409 to progress of a closed attempt: the render then stops without a final event.
  - One export at a time. Others wait, and their deadline keeps running.
  - Drawing runs in a process of its own (draw.ts). It sees no secrets, and a stopped render leaves no files or browser behind. Remotion alone left its temporary folder.
  - @remotion/bundler is only a development dependency. The container needs the built folder workers/media-worker/build/composition, not the bundler.
  - Tests use Playwright's headless shell. Env added: RENDER_BROWSER_PATH (worker, optional). Schema changes: none.
- [x] **4.2 Render lifecycle.** Create W/db/{renders.ts,migrations/0004_render.sql}, A/projects/[id]/render/{route.ts,[jobId]/route.ts} and A/webhooks/worker/render/route.ts. Edit W/lib/worker.ts. DoD — `pnpm exec vitest run tests/render-db.live.test.ts` checks ownership, frozen revision, idempotent dispatch, monotone progress, timeout, single terminal run and signed attachment only after completion.
  - Status: the DoD test passed on the Neon test branch on 2026-12-24, 7 of 7, which also applied migration 0004 there. apps/web/tests/render-db.test.ts runs the same checks offline.
  - Files: those named above, plus W/lib/{render,ingest,r2,env}.ts, apps/web/tests/{render,ingest}.ts, apps/web/tests/render-db{,.live}.test.ts, tests/env.test.ts, .env.example, docs/local.md, W/db/migrations/meta. W/lib/worker.ts already handled both kinds.
  - POST /api/projects/[id]/render takes {requestId, versionId} and answers 202 {id}. Any saved version of the project can be exported. A repeated requestId answers with the same export, even after it failed, so a new click needs a new ID.
  - GET /api/projects/[id]/render/[jobId] answers {id, edlVersionId, status, progressPct, errorCode, createdAt, download}. download is {url, expiresAt} for ten minutes, signed anew on every read, or null. 410 export_expired after seven days, when R2 has deleted the file.
  - Job addresses are signed to outlast the deadline by five minutes, so a job never needs new ones.
  - Schema: migration 0004 adds only the function finish_render. Env added: RENDER_DEADLINE_SECONDS (web, optional, default 1800, includes the wait for earlier exports).
- [x] **4.3 Export UI.** Create W/app/editor/[id]/Export.tsx and edit Studio.tsx. DoD — `pnpm exec playwright test tests/export.spec.ts` edits during export, verifies unchanged downloaded revision, stops polling at terminal status and refreshes expired links.
  - Status: the DoD tests pass offline with the real worker, Remotion and FFmpeg. The downloaded file shows exactly the frames of the version it was started with. The Download button has not been tried with real R2.
  - Files: those named above, plus W/lib/render-client.ts, W/lib/project-client.ts and W/db/projects.ts (latestRender has errorCode), playwright.config.ts, tests/fixtures/{stand-in,render-browser}.ts, workers/media-worker/scripts/bundle.ts (safe when two run at once).
  - One export is shown at a time, the last one started, also after a reload. The button names the version. It is off while a change is being saved or an export runs.
  - The page asks every 3 seconds. Each click on Download gets a new link, which opens in a hidden frame so a failed download cannot replace the editor.
  - Speed on this computer (8 threads, no other load): about 7 frames a second, so 4 to 5 minutes for a full minute. More parallel pages or the graphics card made no real difference.
  - Schema/env changes: none.
- [ ] **4.4 Local parity gate.** Create tests/fixtures/markers.ts and tests/parity-report.md. DoD — `pnpm exec playwright test tests/parity.spec.ts` compares burnt-in frame IDs and caption/SFX onsets around every cut, checks decoded AAC against PCM reference and records cold seeks. Listen on headphones in Player and downloaded MP4. Record any clicks, syllable loss or drift before proceeding.
  - Status: the measurements pass, see tests/parity-report.md. Not ticked: a person still has to listen on headphones and fill in the table there.
  - Files: those named above, plus tests/parity.spec.ts, tests/fixtures/{numbered.ts,editor.ts}, tests/export.spec.ts, scripts/make-sfx.ts, packages/remotion/public/sfx/*.wav, packages/remotion/tests/cues.test.tsx.
  - Found and fixed: sound effects were 3 dB quieter in an export. Every sound file must have two channels, because Remotion turns one-channel files down.
  - makeNumberedMedia now has noise that never repeats instead of a tone, so a test can tell which part of the clip it hears. markers.ts reads frame number, highlighted word and samples from a video or a screenshot.
  - Schema/env changes: none.
- [ ] **4.5 Modal packaging.** Create workers/media-worker/{Dockerfile,.dockerignore,modal_app.py,requirements.txt} and docs/modal.md. Edit M/env.ts and .env.example for cloud bindings. DoD — `pnpm exec vitest run tests/container.live.test.ts` builds from workspace root, verifies Chromium, fonts, FFmpeg, static assets and bundle, excludes dev CLI and secrets, renders offline fixture and validates signed Modal dispatch contract.
  - Status: written, never built. Not ticked: the DoD test needs a Modal account. There is no Docker on this computer, so Modal builds the image and the test checks it there from the inside. Tried here: the install and bundling steps on Linux in WSL (98 MB, no bundler or web app left), the whole self-check on Windows except its font lookup, and dispatch.py against the web app's real signatures (tests/dispatch.test.ts, part of pnpm test, which now needs Python 3.11 or later).
  - Not tried: apt packages, Chrome and Debian's FFmpeg 5.1 in the container (development uses 9.1), and modal_app.py itself. The calls follow Modal's docs of 2026-12-24.
  - Found on Linux with FFmpeg 6.1 on 2026-12-25 and fixed: making a master never ended, because the last frame was repeated for ever, and runProcess never settled when the reader of its output failed. Both would probably have stopped jobs in the container.
  - Open with FFmpeg 6.1: "gives a variable frame rate WebM constant timing" in tests/media.test.ts fails by 7 ms (limit 5). That version moves a whole Opus WebM by its 7 ms of pre-roll. Not tried with 5.1.
  - Files: those named above, plus workers/media-worker/{dispatch.py,scripts/check-container.ts,scripts/install-browser.ts}, M/{run,run-job,local-server,draw,render}.ts, W/lib/{env,worker}.ts, scripts/modal-secret.ts, tests/{container.live,dispatch,env}.test.ts, docs/local.md.
  - The endpoint checks the signature in Python and starts the job with spawn. run-job.ts checks callback and deadline again. A modal.Dict remembers accepted job IDs, so a job starts once.
  - A cloud worker answers to WORKER_CALLBACK_ORIGIN if set, so the browser can stay on localhost while Modal uses a tunnel.
  - For 4.6: the container draws captions with Inter and Noto, but a browser uses the fonts of its own computer, such as Segoe UI. So captions can be wider or break differently in a cloud export than in the preview. Bundling the fonts for both would fix that.
  - Env added, all optional: WORKER_CALLBACK_ORIGIN (web), RENDER_CONCURRENCY (worker). parseCloudEnv requires https and refuses development settings. Schema changes: none.
- [ ] **4.6 Cloud smoke.** Edit docs/modal.md and tests/parity-report.md. DoD — `pnpm exec playwright test tests/modal.live.spec.ts` uses isolated Modal and reachable HTTPS callback, completes ingest → manual edit → AI edit → export → signed download, repeats parity checks, rejects foreign access and verifies failure telemetry. Record manual listening result. No production web deployment.
  - Status: tests/modal.live.spec.ts and the steps in docs/modal.md are written, never run. It skips itself unless WORKER_ORIGIN is on Modal. It needs a Modal sign-in, cloudflared, an AI provider in the settings, and the owner's agreement to one paid transcription and one paid AI edit.
  - tests/fixtures/parity.ts holds the comparison of 4.4, and the cloud test uses the same. There only the timing of captions must match, and not their edges.
