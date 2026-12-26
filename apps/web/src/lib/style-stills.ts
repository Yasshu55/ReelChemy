// Where the stills of the references are kept (SPEC.md §6.10). Neither prefix
// expires, and no address of a still is ever public.

/** One file with 4 to 6 stills of a style of the app, put there by `pnpm styles:reference`. */
export const themeStillsKey = (styleId: string) => `styles/themes/${styleId}/stills.json`;
/** One still of a private style. */
export const userStillKey = (userId: string, rowId: string) => `styles/users/${userId}/${rowId}/${crypto.randomUUID()}.jpg`;
