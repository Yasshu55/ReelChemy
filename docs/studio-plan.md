# ReelChemy Studio: styles, people and horizontal video

**Approved on 25 December 2026. S1 to S8 are built. Still open is a run of the same clip with a second vendor.** The contracts are in SPEC.md, and what was done is in PLAN.md under "Studio".

## 1. What we are building

Upload raw footage, choose a **style** and a **format**, and get a complete draft that follows that style's reference videos. Then keep asking for changes until it is right. Styles are folders that can be added or removed.

## 2. What the references taught us

I looked at frames sampled through every video. I did not listen to the sound, so sound choices still need a check.

### Kinetic Noir (`Style-1`, five podcast clips, four horizontal)

- The person is cut out and placed on pure black, sometimes with a white outline.
- One huge word per thought sits **behind the head**. Where it crosses the body, only its outline shows. Small words sit around it.
- Lettering changes with the meaning: red condensed capitals, flowing script, heavy italic.
- Other sentences build word by word as a glowing block in the empty space **beside** the face.
- Thin red frames, dotted lines and small coordinates move over the picture.
- **Two people:** both are whole, left and right, with the word in the gap between them.
- Opens by widening from a narrow strip. Ends on a scratched-film title card.

### Studio Cards (`Style-2`, two vertical reels)

- One white card above, one caption line, and the speaker in a window below. The head rises slightly out of the window.
- The card changes with the thought: counters, dot grids, bars, tables, a drawn curve, a chat, a scheduler.
- One coloured block behind the key phrase. The speaker grows for the introduction and the ending.

### Clean Explainer (`Style-4`, one horizontal video of 13:42)

- The speaker's own shot, **blurred and darkened**, is the background for graphics.
- Clear chapters: "stage 2 of 4", then "skill 1", with a progress line.
- Diagrams build piece by piece: loops, flows, branches, tables, timelines.
- Proof stands beside the speaker with one large figure under it.
- Screen recordings fill the frame with the speaker in a small window.
- Long stretches show only the speaker. Calm is part of the style.

### Raw to finished (`Style-3`, four comparisons)

| Raw footage | What the edit did | Rule for us |
|---|---|---|
| Speaker in the middle of a wide shot | Moved the speaker aside and darkened the other half for words | Make room before adding text |
| One steady shot | Closer or wider at a new thought | Change the shot with the thought |
| "You're not lazy" | "You're not" small, "lazy." large | One large word per phrase, the rest small |
| A heavy line | Colour drained and the picture dimmed | Use light and colour as emphasis |
| Things that can be filmed | Full-screen clips, or two and three clips stacked | Show the thing itself |
| "Should" against "want" | Two cards, a flat line and a rising line | Draw the relationship |
| A chain of events | One icon with steps joined by a line | Not a checklist |

These give two more styles: **Golden Documentary** (dark brown and gold, horizontal) and **Bold Editorial** (white, black and orange with many clips, vertical).

### Hop

I read the full list of 219 effects in 21 categories and opened two effect pages. Each effect is tied to a spoken cue, such as a number, a contrast, steps, proof or a call to action. We take that idea: **what is being said decides which graphic is used.**

## 3. Two or more people

**The rule: a face is never cut by the edge of the picture.**

| Situation | Vertical | Horizontal |
|---|---|---|
| One person in the shot | Fills the picture | Fills the picture |
| Two people | Two halves, one above the other, each with a whole face | The wide shot if both fit, otherwise two halves side by side |
| Two people while a graphic is shown | Both made smaller to fit the speaker's window | The same |
| Three or four people | A grid | The wide shot, or a grid |
| Faces not found with confidence | The whole frame, with a blurred copy filling the rest | The whole frame |

- With two people, **both are shown by default**. "Follow the speaker" is a choice, not the rule.
- When the layout goes from one person to two, the caption stays in its place and the pictures shrink to make room.
- Every shot in the source is judged on its own, because podcasts already cut between cameras.
- The user can change any part: both, left person, right person, or whole frame.
- Captions and graphics keep away from the faces.

**How it works.** The worker finds faces with a small detector (YuNet, MIT licence), follows them within each shot, and stores their positions as evidence that never changes. The edit stores the choice for each stretch. The processed video already keeps the full wide frame, so the crop is made while drawing.

**Checked by:** a test that goes through every output frame and fails if a detected face is cut by a window edge.

## 4. Vertical and horizontal

- Formats: **Vertical 1080 × 1920** and **Horizontal 1920 × 1080**. The start box suggests the format of the upload.
- Every layout gets a version for each format. Horizontal ones put the graphic **beside** the speaker instead of above.
- The AI chooses the kind of layout and never a position, so one edit can be exported in both formats. Each is checked separately, because lines break differently.
- Today the vertical size is fixed in the edit schema, the compiler, the layouts, the captions, the preview and the dashboard. All of them change. Old projects stay vertical and look the same.
- The limit stays at 5 minutes for now. A video as long as the `Style-4` reference needs its own step later, for planning, cost and export time.

## 5. Styles as folders

```text
styles/
  kinetic-noir/
    style.json     colours, fonts, captions, motion, layouts, which graphics, how often
    STYLE.md       the editing rules the AI follows, with a "never do" list
    beats.json     what each reference does, moment by moment
    preview.jpg    drawn by our own app from test footage
```

- Reference videos stay in `References/` and out of git. They belong to their makers. The app uses our notes about them, not their footage.
- `pnpm styles:check` validates every folder and builds the list. A new folder appears in the app, and a removed one disappears.
- A finished project keeps a copy of its style settings, so removing a style never breaks old videos.
- The AI gets only the chosen style's rules and examples, which keeps styles from blending together.

**First styles:** Kinetic Noir, Studio Cards, Clean Explainer, Golden Documentary, Bold Editorial, and today's Paper look. Blueprint, Marker, Swiss and Riso follow as further folders.

## 6. Graphics

A few strong building blocks, drawn differently by each style. Kinds marked * exist today.

| What is being said | Graphics |
|---|---|
| A strong phrase | Giant word behind the head, word stack beside the face, small-and-large phrase, takeaway* |
| A number | Counter and grid*, large figure beside proof |
| A comparison | Bars*, two cards with drawn lines, split picture |
| Steps or a chain | Joined steps, loop, branch, progress line |
| A list | List* in several looks, icons in a row, stacked clips |
| A change over time | Drawn curve, timeline |
| Proof | Marked pictures*, page with a highlighted line, screen recording with the speaker in a corner |
| A conversation | Chat bubbles, typed request |
| A new section | Chapter title, dimmed or blurred background |
| Mood | Drained colour, slow push, opening strip, end card |

**Against repetition**, enforced by code and not only asked of the AI:

- At most one checklist look in a minute of video.
- Never the same graphic twice in a row.
- At least four kinds of graphic in a one-minute full edit, if the speech allows it.
- A plan that breaks these goes back to the AI with the reason.

**Cutting out the person** is needed for Kinetic Noir, so it moves earlier than I said before. I will compare two or three models with suitable licences on the podcast clips and look at hair, hands and microphones. Only the stretches that need it are processed. If an edge is poor, the word goes beside the person instead.

## 7. More thinking, better result

1. **Understand** the speech: promise, support, payoff, contrasts, and who says what.
2. **Look** at stills: who is where, and where there is empty space.
3. **Storyboard** each moment: words, picture, graphic, sound and reason.
4. **Criticise** it against the style's rules, then rewrite the weak moments.
5. **Build and look again:** draw stills of the real edit and send them to the model. It fixes covered faces, unreadable text and repetition, for at most two rounds.
6. **Export**, then measure loudness, cut words, black frames and cut faces.

A model without vision skips steps 2 and 5, and the app says so. The time limit for a run goes up, and the dashboard shows the current step.

## 8. Models, speech and changes

- **Models:** the list comes from settings, not code: Claude, OpenAI, Gemini, OpenRouter, Groq, Cerebras, or a local server. Claude Code stays for development only.
- **Whisper:** free and open source, but it needs our own computing time and does not tell speakers apart. It becomes a third choice, is compared with Deepgram and Sarvam on real clips, and becomes the default if it holds up.
- **Changes by chat:** the chat may change scenes, style, format and who is shown. Each change is a version that can be undone. "Always do this" can be saved to the user's own copy of a style.

## 9. What I would leave out

| Idea | Why | Instead |
|---|---|---|
| Copying code from the Hop effects and caption repos | Their licences forbid it in a product like ours | Our own versions of the ideas |
| All 219 effects | Many are variations of one idea | About 20 good ones, styled per folder |
| Taking film scenes automatically, as `Style-1` does with a film villain | Copyright, and the user's video could be taken down | Licensed clips, or a clip the user uploads |
| Invented screens that look like proof | Viewers would take them as real | The user's own screenshots, or a clearly drawn illustration |
| AI-generated reference videos | The owner does not want them | Real references and real test clips |
| Free 3D objects made by the AI | Unreliable to draw and export | Cards and type moving in 3D first |

## 10. Build order

Each step ends with tests, looked-at frames and a commit.

| Step | Work | Done when |
|---|---|---|
| **S1 Formats** | Canvas size in the edit, both sets of layouts, preview and export | Old edits look the same, and one test edit exports in both formats |
| **S2 People** | Faces, shots, halves, grids, fallback, manual choice | No face is cut in any frame of the two-person test clips |
| **S3 Style folders** | Style format, loader, picker in the start box and editor. Paper and Studio Cards | Changing the folder changes the video without code changes |
| **S4 Graphics and variety** | New building blocks, repetition rules | A podcast clip without figures gets four or more kinds of graphic |
| **S5 Cutout and Kinetic Noir** | Model comparison, words behind the head | Edges hold in motion on the podcast clips |
| **S6 Explainer, Documentary, Editorial** | Blurred background, chapters, clips in halves and stacks | Each looks related to its reference, side by side |
| **S7 Thinking and checking** | Storyboard, criticism, looking at stills | Planted faults, such as text on a face, are found and fixed |
| **S8 Models, Whisper, chat** | Model list, speech comparison, wider chat | The same clip works with two different vendors |

**The owner tests after S2, S4, S6 and S8.** The half-face problem is solved at S2, and the repeated checklist at S4.

## 11. Decisions

These are my defaults. Change any of them.

1. Both people are shown by default in a two-person shot.
2. The format follows the upload unless the user picks another.
3. The limit stays at 5 minutes until the styles are good.
4. Kinetic Noir and Studio Cards are finished before the other styles.

**Still needed:** one raw two-person clip. The `Style-1` files are finished edits with their graphics burned in, so they can show the goal but cannot be used as test footage.
