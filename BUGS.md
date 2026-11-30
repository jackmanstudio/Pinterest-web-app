# Bug log

Bugs found while auditing and testing the app. Older rounds are in `QA_BUG_REPORT.md` (round 3, 2026-11-27).
Severity: Critical, High, Medium, Low. Status: BUG FOUND, FIXING, TESTING, VERIFIED, BLOCKED.

| ID | Severity | Feature | Title | Status |
|---|---|---|---|---|
| AUD-01 | Medium | Image storage | Storage bucket accepted any file type and size through the storage API | FIXED in code, needs DB update 0020 |
| AUD-02 | Low | Database | 7 database helper functions had no fixed `search_path` | FIXED in code, needs DB update 0020 |
| AUD-03 | Low | Database | Two trigger-only functions could be called through the REST API | FIXED in code, needs DB update 0020 |
| AUD-04 | Medium | Bulk keywords | Editing a saved batch could leave it empty if saving the new keywords failed | VERIFIED |
| AUD-05 | Low | Pin library (mobile) | Page scrolled sideways by 4 px on phones (pin cards wider than the screen) | VERIFIED |
| AUD-06 | Low | Accessibility | 8 form fields had no label for screen readers | VERIFIED |
| AUD-07 | Low | Auth | Leaked-password check is off in Supabase Auth | BLOCKED (setting in Supabase dashboard) |

---

### AUD-01: Storage bucket accepted any file type and size
- **Steps:** a signed-in user calls the Supabase storage API directly and uploads an `.html`, `.svg` or a 500 MB file into their own folder of the `pin-images` bucket.
- **Expected:** only images (JPEG, PNG, WebP) of a sane size are accepted.
- **Actual:** `storage.buckets` showed `file_size_limit = null` and `allowed_mime_types = null` for `pin-images`. The app's own screens only send JPEG/PNG, but the check was only in the browser.
- **Root cause:** the bucket was created without limits.
- **Fix:** `supabase/migrations/0020_bulk_100_and_hardening.sql` sets a 15 MB limit and allows only `image/jpeg`, `image/png`, `image/webp`. Every upload in the code (`src/app/api/images`, `src/lib/batches/server.ts`, `src/lib/autopilot/server.ts`, `src/lib/store/supabase.ts`) sends JPEG or PNG, and the largest stored file today is 297 KB, so nothing that works now is blocked.
- **Tests:** checked live: 19 stored files, all `image/jpeg`. After running 0020, re-check with `select id, file_size_limit, allowed_mime_types from storage.buckets;`.

### AUD-02: Database functions without a fixed search_path
- **Found by:** Supabase security advisor (`function_search_path_mutable`), 7 functions: `touch_updated_at`, `guard_draft_status`, `autopilot_stamp`, `guard_draft_autopilot`, `default_category_names`, `guard_draft_archive`, `guard_notification_update`.
- **Risk:** low (they are not security-definer), but a fixed path is best practice.
- **Fix:** 0020 sets `search_path = public, pg_temp` on each.

### AUD-03: Trigger functions callable through the API
- **Found by:** Supabase advisor: `create_profile` and `snapshot_draft_version` are `SECURITY DEFINER` and executable by `anon`/`authenticated`.
- **Risk:** low. Postgres refuses to run a trigger function outside a trigger, so nothing could be done with them, but they should not be exposed.
- **Fix:** 0020 revokes `EXECUTE` from `public`, `anon` and `authenticated`. Triggers keep working (they run as the table owner). 0020 also revokes `create_workspace`, `delete_workspace` and `record_ai_usage` from signed-out visitors only; they already refused anyone not signed in.

### AUD-04: Editing a batch could leave it empty
- **Steps:** open a saved (not started) bulk batch, change the keywords, save while the insert fails (for example 60 keywords before DB update 0020).
- **Expected:** the batch keeps its old keywords and shows a clear error.
- **Actual:** the old keywords were deleted first, then the insert failed, so the batch had 0 keywords.
- **Root cause:** `PATCH /api/batches/:id` deleted before inserting, with no way back.
- **Fix:** `src/app/api/batches/[id]/route.ts` reads the old keywords first and puts them back if the new insert fails. Over-50 batches on a database without 0020 now get a clear "run update 0020" message (`isBatchPositionLimit` in `src/lib/supabase/compat.ts`) instead of a raw database error.
- **Tests:** `tests/audit-2026-11-30.test.ts` (error detection), typecheck, build.

### AUD-05: Pin library scrolled sideways on phones
- **Steps:** open Pin library at 390 px wide.
- **Actual:** page was 4 px wider than the screen (17 px with the new sort menu before it was fixed).
- **Root cause:** grid items default to `min-width: auto`, so a long card row pushed the card wider than its column.
- **Fix:** `min-w-0` on each card wrapper and on the sort/count row in `src/components/SavedDrafts.tsx`.
- **Tests:** Playwright at 1280, 820 and 390 px: `scrollWidth - innerWidth = 0` on all 16 pages checked.

### AUD-06: Form fields without labels
- **Where:** Brand & categories (new category, colour palette, handle), Tools (link checker x2, UTM link, CSV file), Autopilot (ideas box).
- **Fix:** added `aria-label`s in `Settings.tsx`, `PinDesign.tsx`, `Tools.tsx`, `Autopilot.tsx`.
- **Tests:** Playwright scan for inputs/selects/textareas without a label: 8 before, 0 after.

### AUD-07: Leaked-password protection is off
- **Found by:** Supabase advisor `auth_leaked_password_protection`.
- **Manual action:** Supabase dashboard → Authentication → Sign In / Providers → Email → turn on "Prevent use of leaked passwords" (if your plan offers it).
