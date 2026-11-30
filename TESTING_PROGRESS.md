# Testing progress

Kept in the repo so progress isn't lost between sessions. Statuses: NOT STARTED, IN PROGRESS, BUG FOUND, FIXING, TESTING, VERIFIED, BLOCKED.
Bugs are in `BUGS.md`. Last full run: 2026-11-30.

## How things were tested (2026-11-30)

- **Automated:** `vitest run` 400/400 pass, `npm run typecheck` clean, `eslint` 0 errors (2 old warnings), `next build` OK, `npm audit --omit=dev` 0 vulnerabilities.
- **Browser:** Playwright on a local production build in demo mode, at 1280, 820 and 390 px, 16 pages.
- **Live database:** read-only SQL on Supabase project `ztuhexjcahdsnxsmsgvr`, running queries as a signed-in user (`set role authenticated` + JWT claims) inside a transaction that is rolled back.
- **Not possible from here:** the live site (pin-ai-studio.vercel.app) is not reachable from the test machine, and no one can sign in for Claude, so live end-to-end flows were not clicked through.

## Phase 1: core

| Step | Status | Evidence |
|---|---|---|
| Inspect project (Next.js 16, Supabase auth + Postgres + storage, Vercel, pg_cron jobs, Cloudflare AI) | VERIFIED | Repo + DB inspected |
| Signup / login / logout / reset / protected pages | VERIFIED (earlier rounds) | `tests/api-auth.test.ts`, QA round 3; not re-clicked live |
| User A cannot read User B's data (DB) | VERIFIED | As user A: sees own 13 pins, 0 of user B's pins and files; `owns_workspace(B)` = false |
| User A cannot change User B's data (DB) | VERIFIED | As a stranger: update pins / delete brand settings / rename workspaces affected 0 rows; moving own pin into B's workspace refused by RLS |
| Server routes that use the service key check ownership | VERIFIED | Code review: every admin query is filtered by the caller's workspace (`ownedWorkspace`, `workspace_id` filters) |
| Bulk titles: up to 100 per batch, blanks removed, duplicates shown, nothing silently skipped | VERIFIED in code, BLOCKED live until DB update 0020 runs | `tests/bulk-batches.test.ts` (100 titles → 100 keywords in order; 100 × 1 pin = 100 pins, 100 images) |

## Phase 2: images

Owned by the image-quality work (PR #34 merged, PR #36 open). Not repeated here.

## Phase 3: SEO

| Step | Status | Evidence |
|---|---|---|
| SEO score + Fix one pin + Undo | VERIFIED (earlier, PR #31) | existing tests |
| Fix all pins | VERIFIED | Playwright |
| Fix selected pins (new) | VERIFIED | Playwright: tick 1 pin → "Fix selected (1)" → "1 pin optimised · average score 70 → 82" |
| Failed fixes counted + Retry failed (new) | VERIFIED in code | Each pin is saved on its own; failures listed with a Retry button |

## Phase 4: library and bulk management

| Step | Status | Evidence |
|---|---|---|
| Search + filter by status, category, date | VERIFIED (earlier) | existing |
| Sort: newest, oldest, recently edited, SEO score high/low, title, status (new) | VERIFIED | `tests/audit-2026-11-30.test.ts` + Playwright (order changes as expected) |
| Select pins, bulk delete/schedule/board, export | VERIFIED (PR #32, #33) | existing |

## Phase 5: CSV / PDF export

VERIFIED in PR #33 (tests in `tests/pin-export.test.ts`). Not repeated.

## Phase 6: Pinterest

| Step | Status | Evidence |
|---|---|---|
| OAuth, boards, publish, schedule, retry, duplicate prevention | BLOCKED | Pinterest app keys are not set yet (owner will add them last). Unit tests cover the logic (`tests/pinterest*.test.ts`), but nothing was sent to Pinterest. |

## Phase 7–8: database and security

| Check | Status | Evidence |
|---|---|---|
| RLS on every table (25) | VERIFIED | `pg_class.relrowsecurity` true for all; 2 tables with no policy are server-only on purpose |
| Security-definer functions | VERIFIED | Worker functions revoked from anon/authenticated; user-facing ones check `auth.uid()` |
| Storage bucket private, owner-folder policies | VERIFIED | `pin-images` is private; policies use `owns_workspace_folder` |
| Storage file type/size limits | FIXED, needs DB update 0020 | BUGS AUD-01 |
| Secrets in git history | VERIFIED | Scanned all commits for API keys, JWTs, private keys: none. Only `.env.example` (no real values) is tracked |
| Secrets in browser code | VERIFIED | Only `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_AUTH_GOOGLE` are public (all safe to be public); service key is `server-only` |
| Tokens not in localStorage | VERIFIED | Pinterest tokens are stored encrypted in `pinterest_connections` (no browser access) |
| Security headers (CSP, HSTS, frame DENY, nosniff) | VERIFIED in config | `next.config.ts`; live `curl` not possible from here |
| Dependency vulnerabilities | VERIFIED | `npm audit --omit=dev`: 0 |
| Leaked-password check | BLOCKED | Supabase dashboard setting (BUGS AUD-07) |

## Phase 9: performance (local production build, no network delay)

| Page | Desktop LCP | Phone (4× slower CPU) LCP | CLS |
|---|---|---|---|
| /login | 0.16 s | 0.22 s | 0.03 |
| Dashboard | 0.32 s | 0.66 s | 0 |
| Pin library | 0.22 s | 0.72 s | 0 |

All well under the targets (LCP ≤ 2.5 s, CLS ≤ 0.1). Real-world numbers on Vercel will be higher because of network time; INP was not measured.

## Phase 10: UI and accessibility

| Check | Status | Evidence |
|---|---|---|
| No sideways scrolling at 1280 / 820 / 390 px (16 pages) | VERIFIED | AUD-05 fixed |
| Every field has a label | VERIFIED | AUD-06 fixed, 0 left |
| Every button/link has a name, every image has alt | VERIFIED | Playwright scan: 0 missing |
| Small tap targets (calendar day cells, settings chips) | NOT STARTED | Low priority, noted |
