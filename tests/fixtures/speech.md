# Speech clip for the ingest tests

`tests/ingest.live.spec.ts` uploads one clip of a person or voice reading the script below. The clip is not in git. Put it at `tests/fixtures/local/speech.mp4`, or set `SPEECH_CLIP` to its full path.

- MP4 with sound, about 45 seconds. It must be over 30 and at most 60 seconds, so that Sarvam uses its Batch API.
- The live test sends the sound to Deepgram and Sarvam. Use only a voice whose owner agreed to that.

On Windows, this makes one with a built-in computer voice, so nobody's consent is needed. It works offline and needs FFmpeg:

```powershell
node tests/fixtures/make-speech.mjs
```

## Script

Leave a clear pause between paragraphs.

<!-- script -->
Hello everyone, and welcome to my kitchen. Today I want to show you how to make a really good cup of coffee at home.

First, um, boil some fresh water and let it rest for one minute. Water that is too hot makes the coffee taste bitter.

Next, weigh the coffee. I use fifteen grams for one cup. Grind it just before you brew, because fresh coffee has more flavour.

Now pour the water slowly in small circles. Wait thirty seconds, then pour again until the cup is full.

Finally, take a sip, and enjoy your morning. If this helped you, please follow my channel for another recipe tomorrow. Goodbye!
<!-- end -->

## Words the test expects

The tests look for these words, in this order, in any upper or lower case:

<!-- expected -->
kitchen, coffee, water, bitter, grams, flavour|flavor, circles, enjoy, channel, goodbye
<!-- end -->
