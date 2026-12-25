# Styles

Each folder here is one look that can be chosen for a video.

- **Add one:** copy a folder, rename it, and give `style.json` the same `id` and a new `name`. Change what you like, then run `pnpm styles:preview <id>` and `pnpm styles:check`. `styles/paper/style.json` shows the usual settings.
- **Change one:** edit its files and run the same two commands. Videos that exist keep the old look until the style is chosen again.
- **Remove one:** delete its folder and run `pnpm styles:check`. Only `paper` has to stay.

What each file is for is in SPEC.md, §4 "Styles".
