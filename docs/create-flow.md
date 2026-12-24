# One upload, one finished video

**Draft of 24 December 2026, waiting for the owner's yes.** Afterwards SPEC.md and PLAN.md take it over, ticket by ticket. It replaces the approval step of [auto-edit.md](auto-edit.md). The editing rules there stay.

## What the owner wants

1. The dashboard opens with one box, like a chat: a raw video, optional pictures (recommended), an optional prompt, a style and a model.
2. **Full AI edit** is the default. **Captions only** makes the first edit as today and asks no model to plan it.
3. Everything after sending is automatic. The user waits on the dashboard and sees the step it is at.
4. The finished video appears, with a download. Changes come afterwards: text, colors, transcript, pauses, scenes, or a new request to the AI.
5. Pictures are **evidence to show in the video**, not examples of a look. The AI decides when each appears, from what is said.
6. Models: Claude Sonnet (default) and Claude Opus, through Claude Code on this computer. Paid APIs before going online. Sarvam is no longer offered for planning.
7. One very good default style that suits most videos. More styles later.
8. B-roll that matches what is said, motion graphics, sound effects, and pauses cut gently.

## What happens after sending

| Step on screen | Work | Exists |
|---|---|---|
| Uploading | Video and pictures go to R2 | yes, separately |
| Listening | Master, silences, speech to text | yes |
| Looking at your pictures | The model describes each picture and marks the regions that matter | new |
| Planning the edit | One call plans cuts, captions and scenes. The server checks every idea | yes |
| Finding B-roll | The server searches the allowed sources. The model picks from the results by looking at them | new |
| Building | The server applies all ideas that hold. Doubtful cuts are left out and offered later | partly |
| Making the video | The MP4 is rendered at once, so the download is ready | started by hand today |

- The edit can be watched as soon as it is built. The MP4 follows some minutes later. A later change makes a new MP4 necessary.
- If planning fails, the user still gets the captions, is told so, and can try again. Nothing is lost.
- The project stores the prompt, mode, style and model. A reload or closed tab never loses or repeats a paid step.

## What the references do that we do not

Both finished references keep one **stage** almost all the time: a white card above, one line of caption, the speaker in a window below. The card changes with nearly every sentence. The speaker fills the picture at the start, or at the end for the call to action.

| Seen in the references | Today | Plan |
|---|---|---|
| Pictures side by side, a figure circled when it is said | One picture, or copies of it | `evidence` |
| A figure counts up to a large number | No | `figure` |
| 64 of 100 dots, 79 of 100 squares | No | `figure` with a grid |
| Two bars, then the net result | Yes | keep |
| Lists and two-column lists, filled row by row, with highlighted rows | No | `list` |
| Steps joined by a path | No | `steps` |
| A chat with a typed request | No | `list` first, a chat later |
| Name card, card for the call to action | No | `card` |
| Spoken phrase on a colored block in the caption | Only Highlight Box, per word | the default look of a stage |
| Head stands out of the window | No | later, it needs a cutout of the person |

## New elements

All are drawn by our own code. The model picks an element, its words and its pictures. It never writes code, positions or figures.

- **`evidence`** — 1 to 4 pictures. Each reveal does one thing on one spoken word: `focus` a picture (large and sharp, the others small and dim), `circle` or `zoom` a marked region, `compare` two side by side with an arrow. A screenshot of a post sits alone on the stage while the speaker is in the small window.
- **`figure`** — one spoken number that counts up, with its label in the speaker's words. A percentage, or "64 out of 100", may fill a grid of 100.
- **`list`** — 2 to 6 rows of spoken words, in one or two columns, each on its word. A row can be highlighted or struck out.
- **`steps`** — 2 to 4 spoken phrases joined by a drawn path, in order or as a loop.
- **`card`** — a name or a call to action under the speaker, from spoken words.

**The before and after example.** "Before it was 500,000 followers, and after two days 1 million": the old screenshot arrives large and its count is circled on "500,000". On "after two days" it moves left, gets small and dims. The new one arrives on the right, with an arrow between them, and its count is circled on "1 million".

**Truth.** Figures drawn by us come only from speech. Figures inside a picture are only circled, never typed again. Regions come from the model, are checked to lie inside the picture, and are drawn with a margin. If none is found, the whole picture is focused.

**Without pictures** the stage still works from what is said, through figures, lists, steps and large phrases. A video with neither says less on the stage, and the speaker stays large for longer.

## Pictures and models

- Claude Code can look at pictures without any tools. In a trial it read a sample profile and boxed its follower count in 5 s.
- Pictures are sent to the chosen model. The box says so.

## The default style

Eleven PunchEdit styles and the owner's two finished reels were compared. The light ones differ in decoration, and share one structure. The default takes that structure from the owner's reels and adds a few marks from "marker notes".

- **Look:** off-white paper, near-black text, one accent color the user can change. One clean sans for everything, with handwriting for one or two expressive words.
- **Marks:** highlighter behind a word, hand-drawn circle, underline and arrow, a taped photo. They point at something that is being said. They are never decoration.
- **Layouts:** speaker full, stage above the speaker, picture band above the speaker, full graphic. The layout changes when the thought does, about every 2 to 5 seconds. Never the same layout for more than three thoughts in a row, unless the user asks for calm.
- **Opening:** the first 2 seconds always show the promise of the video in the speaker's words.
- **Face:** nothing covers it. The speaker is out of sight for at most 4 seconds at a time.
- **Built as data:** colors, fonts, marks and motion live in one style definition, so a second style is a new definition and not new scenes.

The dark, blueprint, riso and pastel styles are stronger looks for narrower topics. They come later.

## B-roll

The model says what a line needs, as search words and one of two kinds. The server does the search, and the model picks from small previews or rejects them all. It never gives an address to download.

| Order | Source | Used for | Terms, read on 24 December 2026 |
|---|---|---|---|
| 1 | The user's own pictures and clips | Anything they fit | The user's responsibility |
| 2 | Coverr videos | General lines: an office, a runner, money | Free key at once, 50 requests an hour. Its license names video editors as an allowed use. The app shows one "Videos by Coverr" link, and a post made with a clip credits "Videos by Coverr (coverr.co)" in its description |
| 3 | Pixabay videos and photos, if a key can be had | General lines Coverr has nothing for | Free, credit not required. Its API page could not be read, so limits and new keys are to be checked |
| 4 | Wikimedia Commons | Named people, places, products | Only public domain, CC0 and CC BY. The credit is stored and offered as text for the post |

- Pexels gives out no new API keys at the moment. The search sits behind one small interface, so it or another source can be added later.
- From Coverr only free clips are used, and none marked as made by AI. Search results are kept for a day to stay within the limit.
- **Not copied automatically:** clips from YouTube, Instagram, news sites or films. Whoever published them owns them, and using them can get the user's video taken down. PunchEdit does fetch such material, and tells its users to use other sources for ads. The user can upload such a clip and decide for themselves.
- A line without a good match gets a graphic or the speaker, not a weak clip.
- B-roll must not pass for evidence. A stock photo is never shown as the real person, event or result.
- A chosen file is copied to the project, checked and converted by the worker like an upload, so a later render never depends on the web. Clips have no sound and last 1.5 to 4 seconds.
- One switch turns B-roll off. Each clip can be replaced or removed afterwards.

## Pauses

The podcast clip of 59 seconds, measured with the real cutter:

| Setting | Cuts | Removed |
|---|---|---|
| Today: pauses from 150 ms, 60 ms left on each side | 13 | 3.5 s |
| **New default: from 350 ms, 120 ms left on each side** | 9 | 2.1 s |
| From 600 ms, 200 ms left on each side | 3 | 1.0 s |

A silence cut shorter than 100 ms is not made at all. It saves nothing and can be heard as a jump. A pause before an important line stays. The start box offers Gentle (default) and Tight. Existing projects keep their setting. The numbers are to be confirmed by ear in the first trial.

## Sound effects

The model picks which sound plays on which word. Our code plays it, quietly under the voice. Claude cannot record sound, but simple effects can be made by code: the four we have (whoosh, pop, ding, thud) were made that way, so nobody else owns them. CF.4 adds pen stroke, paper, tick, count-up and a soft rise. If a made one sounds cheap, it is replaced by a recorded file with a license that allows it. Music comes later.

## Taken from simcraft

Used as advice in our instructions and checks, not as code to run: one idea at a time, the subject fills the stage, nothing appears without a cause, hold about a second for four words, show the before, evidence must be real, and check stills at phone size. It makes videos by letting an agent write a new web page and run it. An app with many users cannot run such code safely, and its result could not be edited afterwards.

## Build order

Each ticket ends with tests, looked-at frames and a commit.

1. **CF.1 Default style and stage.** Style definition, layouts, caption block, marks. `figure`, `list`, `steps` and `card`.
2. **CF.2 Pictures as evidence.** Several pictures, focus, dim, circle, zoom, compare. The model looks at the pictures. Sonnet and Opus to choose from.
3. **CF.3 B-roll.** Coverr first, then Wikimedia Commons, and Pixabay if a key can be had. Moving clips in scenes.
4. **CF.4 Rhythm and sound.** Gentle pauses, the new sounds, checks for the change of layout.
5. **CF.5 Automatic process.** Store the request, run every step by itself, start the MP4, recover from failures.
6. **CF.6 Start box and progress** on the dashboard, with captions only.
7. **CF.7 Result page.** The video first, the tools beside it, doubtful cuts offered, download.
8. **CF.8 Trial** with a real clip and real screenshots, compared with the references side by side.

Not now: more styles, cutout of the person, music, clips from arbitrary websites.
