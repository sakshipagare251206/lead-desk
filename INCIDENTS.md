# Lead Desk incident report

## 1. Leads missing from the morning digest

- **Incident:** Leads were omitted from the digest for the prior IST calendar day.
- **Root cause:** `digestWindow` parsed its start-of-day string without a timezone, so the reporting window depended on the server's local timezone even though lead timestamps are UTC and the report is based on IST calendar dates. On a UTC host, the start instant shifted later and omitted part of the intended IST day. The old inclusive last-millisecond end bound was also fragile at precision and midnight boundaries.
- **Files modified:** `server/lib/time.js`, `server/lib/digest.js`, `test/digest.test.js`.
- **Fix:** Build the reporting date and both UTC instants from explicit IST calendar boundaries; query using `[start, end)` so the next day's midnight is not included.
- **Regression test:** `test/digest.test.js` forces UTC and checks the first and last instants of the previous IST day, including a late-night lead and exclusion of the following day.
- **Result:** Before the fix, the UTC test returned one lead instead of two. After the fix, `node --test test/digest.test.js` passed (1 test).

## 2. Today's counter resetting on the live site

- **Incident:** The dashboard counter could drop to zero after a server instance restarted or a request reached a different instance.
- **Root cause:** `leadsToday` and `counterDay` were process-local variables in `server/app.js`; the count was not reconstructed from SQLite.
- **Files modified:** `server/app.js`, `server/lib/time.js`, `test/leads.test.js`, `test/helpers.js`.
- **Fix:** Compute the count from persisted `leads.created_at` records for the current IST calendar day. Reuse the same explicit IST boundary helper as the digest.
- **Regression test:** `test/leads.test.js` keeps the database while replacing the API instance, with records on each side of the IST day boundaries.
- **Result:** Before the fix, the restarted API returned zero instead of one. After the fix, the targeted test passed.

## 3. Slow leads list

- **Incident:** Loading a few hundred leads took several seconds.
- **Root cause:** The list handler queried the lead rows, then issued separate owner and note-count queries for every lead. Three leads caused seven prepared statements, with the pattern growing by two queries per row.
- **Files modified:** `server/app.js`, `server/migrations/004_lead_list_indexes.sql`, `test/leads.test.js`, `test/helpers.js`.
- **Fix:** Fetch leads, owner names, and note counts in one joined/aggregated query. Add indexes for lead recency, team filtering, and note lookup. The existing all-leads response and UI are preserved; pagination was not added because eliminating the network-round-trip N+1 bottleneck addresses the measured cause without changing the interface.
- **Regression test:** `test/leads.test.js` asserts the result shape and verifies that listing three records uses a fixed two prepared statements, including the authenticated-user lookup.
- **Result:** The pre-fix request used seven statements; the fixed request used two. The focused test passed.

## 4. Sales manager seeing Accounts leads

- **Incident:** A sales manager could see another team's leads.
- **Root cause:** `leadScope` treated both managers and admins as unrestricted. Lead-detail and note-creation routes also checked only whether a lead existed, not whether it was in the requesting user's scope.
- **Files modified:** `server/lib/access.js`, `server/app.js`, `test/leads.test.js`.
- **Fix:** Restrict managers to their own team, retain cross-team access for admins, and apply the same scope when viewing a lead or creating a note. Unauthorized cross-team lookups return 404.
- **Regression test:** `test/leads.test.js` checks list, direct detail, and note-creation access for a sales manager, plus legitimate admin access.
- **Result:** The pre-fix test found Accounts leads in the sales manager's list. The fixed authorization test passed.
- **Security limitation:** The existing demo has no authentication; it trusts the caller-provided `x-user-id` header. Team scoping is enforced for the resolved user, but a caller can still impersonate another user by changing that header. Replacing this identity mechanism requires an authentication design outside the existing architecture.

## 5. Notes appearing empty after migration

- **Incident:** Existing notes were stored but appeared empty in the application after the notes-content migration.
- **Root cause:** Migration `003_notes_content.sql` added `content` and then copied `body` only where `content IS NOT NULL`. Newly added column values are null, so existing text was not copied. The detail route reads `content`.
- **Files modified:** `server/migrations/005_backfill_note_content.sql`, `server/seed.js`, `test/migrations.test.js`.
- **Fix:** Add a forward-only migration that fills only null `content` values from non-null `body`, preserving stored text and any existing content. Leave already-applied migration 003 unchanged. Seeded notes now populate both columns so they display immediately on a newly seeded database.
- **Regression test:** `test/migrations.test.js` starts from the pre-content schema, applies the real migrations, and verifies both the preserved `body` and the note text returned by the API.
- **Result:** Before the fix, the detail response contained `text: null`. After the corrective migration, the test passed and existing note text remained intact.

## 6. Duplicate leads and thank-you messages

- **Incident:** Repeated or concurrent form submissions created duplicate leads and sent duplicate thank-you messages.
- **Root cause:** Although the form generated a `submission_id`, the API did not use it for deduplication. It committed the lead and idempotency mapping before awaiting mailer processing, leaving a crash/failure window where a lead existed without an outbox record.
- **Files modified:** `server/app.js`, `server/lib/mailer.js`, `server/migrations/006_lead_submission_keys.sql`, `web/src/EnquiryForm.jsx`, `test/helpers.js`, `test/leads.test.js`, `test/migrations.test.js`.
- **Fix:** Add a unique submission-key table and transactionally associate each key with its first lead. Add synchronous `mailer.enqueue` for outbox insertion and commit the lead, key, and outbox record together; keep the existing asynchronous `mailer.send` interface for digest messages. Retries return the original lead without another outbox row. The form blocks duplicate in-flight clicks and ignores follow-up submits after success until the user edits the form; failed requests retain the same key for retry. The migration maps existing duplicate keys to the lowest lead ID without deleting or changing any lead rows.
- **Regression tests:** `test/leads.test.js` submits the same key concurrently and asserts one lead, one outbox message, a shared lead ID, and one `201` plus one `200` response. A failure injected after the outbox insert verifies transaction rollback leaves no lead, key, or outbox row, then verifies a retry succeeds exactly once. `test/migrations.test.js` verifies legacy duplicate lead rows remain present after the key table is populated.
- **Result:** Before the deduplication fix, both concurrent requests returned `201`. The targeted failure/retry regression passed: the simulated outbox failure returned `500` and left all three tables unchanged; retry created one lead, one key, and one outbox record, while another retry returned the existing lead without creating another record.
- **Compatibility limitation:** Requests without a `submission_id` remain accepted for compatibility and cannot be deduplicated reliably. Clients that may retry must send and reuse a stable ID.

## Verification summary

- Test discovery: changed the package script to the Node test runner's quoted `test/*.test.js` glob, avoiding passing a directory path that is not handled consistently on Node 22. The glob matched all three test files in the test folder; the helper module is no longer run as an empty test.
- Full backend suite: `npm test` — **11 passed, 0 failed**. Repeated with `TZ=UTC`; **11 passed, 0 failed**. The failure-injection test passed within both complete runs.
- Frontend production build: `npm run build` — **passed**. Vite emitted its existing notice that the configured `dist` output directory is outside the `web` project root and will not be emptied.
- The available runtime was Node **v26.13.1**. Node.js 22 was not installed, so execution specifically under Node 22 could not be verified here.
- Local README-style startup check: `npm run seed`, `npm run server`, and `npm run web` all started with an isolated test database. API health returned `{ "ok": true }`; the seeded admin listed 400 leads and the sales manager UI listed 266 sales leads only. A browser form submission displayed one thank-you message; a forced follow-up click produced no extra message or browser console error.
- There is no separate frontend test script or frontend test suite in this repository.
- Production deployment and hosted-SQLite concurrency behavior were not exercised in this local environment.
