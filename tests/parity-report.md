# Preview and export compared

`pnpm exec playwright test tests/parity.spec.ts` measures this and prints new numbers. It exports a 12 second clip whose picture is its own frame number and whose sound never repeats, with three cuts. The numbers below are from before the sound effects were removed on 2026-12-26.

## On this computer, 2026-12-23

Windows 11, Chrome, FFmpeg 9.1, Remotion 4.0.551. Storage, database and speech were stand-ins. The worker, Remotion and FFmpeg were real.

| What | Result |
|---|---|
| Exported pictures | All 276 frames show exactly the source frame the edit names |
| Captions in the export | All 19 changes of the highlighted word happen at the exact frame |
| Player against export | Same picture at 25 frames around every cut, sound effect and the first words. Caption edges at most 1 pixel apart in a picture 270 wide |
| Sound at the 3 cuts | 0 samples early or late, level within 0.3 %, over 0.9998 alike |
| Clicks at the cuts | None measured. The largest difference near a cut is 0.0018 of full scale, less than in the sound around it |
| Sound effects | 0 samples early or late, level within 1.3 % |
| Length of the sound | 768 samples (16 ms) of silence more than the picture, because AAC works in blocks |
| First seek to a part, each request 700 ms late | 0.9 to 1.5 s until the exact picture shows, 0.2 s for the start |

Playback without seeking, cold and warm, is measured by `tests/player.spec.ts`.

**Found and fixed:** sound effects were 3 dB quieter in the export than in the preview. Remotion turns a file with one channel down when it makes it stereo, and a browser does not. The four files now have two equal channels. Speech was never affected, because ingest always stores it in stereo.

## Scenes, 2026-12-24

The invoice clip with four scenes, a chart, a pile of paper and handwriting, compared at 33 frames around every move, reveal and hold. Each picture is reduced to 54 × 96 colors, which forgives the video codec.

| What | Result |
|---|---|
| Average difference, of 255 | about 3, at most 5.2 |
| Worst twentieth of a picture | at most 23 |

**Found and fixed:** a source clip in full range or with standard-definition colors lost contrast in the export. Ingest now stores one kind of color. FFmpeg also darkens a picture that it shrinks before converting, so the test converts first.

**Not covered:** captions were drawn by the same computer both times, so its fonts were the same. The cloud container has other fonts, see 4.6.

## Listening

Not done yet. Someone has to listen on headphones to the same project in the editor and in the downloaded MP4, and note any click, lost syllable or drift, with its time.

| Date | Clip | Player | MP4 | Listener |
|---|---|---|---|---|
| | | | | |

## In the cloud

Not done yet. See ticket 4.6.
