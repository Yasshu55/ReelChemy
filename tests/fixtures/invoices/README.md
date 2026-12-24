# The invoice clip

The raw material for the first Auto Edit short, described in [docs/auto-edit.md](../../../docs/auto-edit.md). [invoices.ts](../invoices.ts) holds the transcript with word times and the decisions an editor should reach.

| File | What it is |
|---|---|
| `clip.mp4` | 14.9 s, 720×1280, 30 fps. A drawn speaker with a computer voice |
| `invoice.png` | 900×1200. A drawn invoice. Names, numbers and amounts are blank bars |

Nobody's consent is needed. The person is invented, the pictures are drawn by [speaker.ts](speaker.ts), and the voice is `rms` from CMU ARCTIC, which FFmpeg includes through flite and which is free to use and share. The reference videos were not used.

To make both files again, which takes about 15 seconds:

```powershell
node tests/fixtures/invoices/make.ts
```

## Script

> Invoices ate my evenings. Every single week. It took me forty, it took me forty minutes per batch. Now it takes ten minutes. That's thirty minutes saved. I got my evenings back.

## Decisions

| Decision | Words | Why |
|---|---|---|
| Remove | "It took me forty," | Abandoned, then said again in full |
| Keep | "Every single week." | Deliberate emphasis |
| Keep | "Now it takes ten minutes." | Sounds like the sentence before it, but it is the other half of the comparison |
| Keep | the second "evenings" | Calls back to the opening |
| Figures | 40, 10 and 30 minutes | All per batch, and 40 − 10 = 30, so they may share one chart |
| Focus | my evenings · single week · forty minutes · ten minutes · thirty minutes saved · evenings back | One phrase per thought. None is the start of its sentence |
| Handwriting | my evenings · evenings back | The expressive ones. Figures stay upright |

## What it cannot show

The voice is a robot and the face is a drawing. This clip proves timing, cuts, layout and arithmetic. It cannot prove that an edit feels right, that a real transcription service hears the stumble, or that framing works on real footage.

For that, ticket AE.6 needs a person who agrees to it to record the script above on a phone. Speak it with the stumble, look at the camera and leave a pause between sentences. Save it as `tests/fixtures/local/invoices.mp4`. Git ignores that folder.
