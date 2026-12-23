// Stands in for @vercel/oidc, see next.config.ts. The AI SDK loads that package
// only for Vercel's own gateway, which this app never uses, but it brings code
// that starts programs into the server bundle.
export function getVercelOidcToken(): never {
  throw new Error("Vercel's AI gateway is not used in this app");
}
