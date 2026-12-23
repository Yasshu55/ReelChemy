# CLAUDE.md
Always read and follow `SPEC.md`, `AGENTS.md`, and `PLAN.md` before editing code.

## Active Overrides (v1)
- Local development uses plain `http://localhost:3000` (skip local CA / local HTTPS setup; set cookie `Secure` flag only when `NODE_ENV === "production"`).
- Skip Ticket `1.5` (email/password auth) for v1; Google OAuth PKCE + JWT only.
- Commit cleanly after every individual ticket passes `pnpm typecheck && pnpm test`.
- Do not weaken tests or skip assertions to make a ticket pass.