# Styles

Each folder here is one look that can be chosen for a video.

- **Add one:** copy a folder, rename it, and give `style.json` the same `id` and a new `name`. Change what you like, then run `pnpm styles:preview <id>` and `pnpm styles:check`. `styles/paper/style.json` shows the usual settings.
- **Change one:** edit its files and run the same two commands. Videos that exist keep the old look until the style is chosen again.
- **Remove one:** delete its folder and run `pnpm styles:check`. Only `paper` has to stay.

## Measure a reference

```sh
pnpm styles:reference studio-cards References/one.mp4 --stt deepgram
```

prints the shot lengths, cuts per minute, how often the speaker is alone, and how the captions are set. Everything runs on this computer, except the speech, which goes to the named provider and costs a little. Without `--stt` the captions are not measured. `--write` puts the numbers into `measures.json` of the folder, so that the AI reads them with the rules. `--store` keeps 6 stills in the private bucket of `.env.local`, for the check that compares an edit with its reference. The folders `References/` and `Raw-Clips/` are ignored by git. Never put a video of somebody else into the repository.

What each file is for is in SPEC.md, §4 "Styles".
