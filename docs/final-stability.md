# Final Advent stability — draft, not approved for deployment

Base: 0f5d6abbbd90c9b708ce035b191c0adf568d3580. Branch: fix/advent-final-stability.

## Findings and scope

Reported production incidents (not independently accessed here): HTTP Auth Hook timeouts, 500 on verification/refresh, stale sessions and 12 pending task-17 reservations for five users without objects. A reserve transaction followed by a failed upload explains the observed pattern; it does not prove a specific network or Storage root cause.

- auth-email-policy/handler.ts verifies signed Standard Webhooks and reads environment variables. No database/API/HTTP calls are performed by its handler. Both signup and access-token policies, signature verification, exact domain, exceptions, and the original claims remain intact. Likely causes of intermittent hook timeout include HTTP transport, gateway/Edge availability or cold start; no measurement establishes which.
- auth.ts already has a single-flight initialization and uses the SDK's single client; auth-storage.ts keeps the existing key and cross-tab storage. Restore errors now prioritize confirmed transport/hook failure over an ambiguous HTTP denial. Retry on focus, online, visible and explicitly from the login form; no custom refresh rotation or automatic OTP replay. OTP verification returns an existing same-email session result without reusing a consumed code.
- attachments.service.ts previously stopped after failed upload, leaving a pending reservation; repeating the UI created another reserve. The draft keeps the exact File in page memory, retries known reservations scoped to the current account and operation, reconciles ready rows, and only attempts confirmation after acknowledged upload or readable matching object. Upsert stays false. Reservation mutations disable automatic PostgREST retries. An uncertain reserve response without ID is not replayed for the same selected file.
- No SQL mutation, migration, production credentials, Edge function deployment or Auth Hook switch. No changes to calendar prefetch, deadlines, task content or admin permissions.

## Blockers / residual risk

The checked-in migrations do not contain the full production definitions of reserve_task_attachment, reserve_attachment_replacement, confirm_task_attachment, delete_task_attachment, prepare_attachment_cleanup, finish_attachment_cleanup_v2, release_attachment_cleanup and related policies. The cleanup function source is under supabase/migrations/functions, not the normal deployment directory; deployed version and invocation auth are unverified. Therefore the draft cannot safely change cancellation, locking, expiry or cleanup server-side. It is not a full end-to-end resolution.

- A confirmed upload failure retains the known reservation for a same-page retry; cancel only clears the local File, never deletes an uncertain object. Existing pending rows are not modified. Expired or uncertain reservations still depend on verified server cleanup. Lost reserve responses across reload/new file, multiple tabs and true server-wide idempotency require an audited backend RPC.
- Pending object read may be denied by Storage RLS. Never bypass it; if proof is unavailable the draft does not confirm the object. If a valid object exists but is inaccessible pending confirmation, the operator must reconcile it with the existing server RPC.
- Individual network deadlines bound attachment HTTP operations but total time also depends on SDK initialization and server/transport retries. Slow networks may still time out.
- SDK may independently invalidate a refresh token; this patch does not change the SDK or treat an unverified session as valid. Browser-specific behavior and multi-tab races require staged testing.

## Production read-only preflight / existing reservations

1. Run docs/sql/final-stability-preflight.sql. Review per-row results for task 17, expiry, replacement references, object metadata and ready totals. Save the private snapshot.
2. In Dashboard Edge Functions → cleanup-attachments → Logs/Invocations, find actual scheduled requests and HTTP results. Check for 401/403/409/500, timeouts, cleanup_started/cleanup_finished, failed/deferred and recovery_required. Cron succeeded means only that the scheduling SQL ran.
3. Inspect current definitions of attachment RPCs with pg_get_functiondef(p.oid) in the SQL Editor for names listed by preflight. Do not publish secret values or raw cron command. Verify ownership, RLS, task availability, exact reservation path, object metadata validation, locking and replacement semantics.
4. Only using the known authorized invocation mechanism, invoke deployed cleanup with JSON {"dry_run":true,"limit":100} (no mutation). Verify candidate IDs and statuses against preflight. If any expired pending has an object, inspect/reconcile it before cleanup. Never use direct DELETE on storage.objects or bulk-delete attachments.
5. For the 12 reported rows: if still pending, expired, and no Storage object exists, use the existing audited server cleanup mechanism only after verifying its candidate scope, authorization and lock. If the function's actual cleanup batch includes other uncertain objects, stop and inspect. Do not run a broad destructive update. If cleanup is stuck in cleaning/lock, inspect deployed RPC before release; never manually reset an active run.

## Auth Hook decision

Retain current Before User Created and Custom Access Token HTTP hooks. A PostgreSQL token hook could eliminate the HTTP hop, but it requires a private authoritative configuration synchronized with ENFORCE_CORPORATE_EMAIL and ALLOWED_EMAIL_EXCEPTIONS, exact validation parity and grants restricted to supabase_auth_admin. Do not add a second unsynchronized domain switch or default to allow-all. Preserve all original claims and reject malformed identities. No Dashboard change or function deploy required for this frontend draft.

## Verification / release gate

### CI follow-up (2026-12-23)

- Run 51310255581: 303 browser tests passed, 15 failed, 4 skipped. Nine failures came from a fixed port in the recovery test; the preview uses an ephemeral AUDIT_BASE_URL. Both the redirect assertion and the independent context now use the configured baseURL.
- The original main (`0f5d6ab`) and original PR (`979d19d`) contain identical video fixtures, catalog, playback components, calendar service, calendar store and the three failing specs. Comparison run 51325147293 checks these revisions without changing the assertions. The PR baseline reproduced six failures, including HTTP 206 with correct MP4 MIME type followed by `DEMUXER_ERROR_NO_SUPPORTED_STREAMS` from `/usr/bin/chromium` (no H.264/AAC support). Local ffprobe and preview Range checks confirmed all five real MP4s exist and are H.264/yuv420p + AAC.
- Playwright now selects its installed full Chromium channel instead of an implicit system executable. Explicit `CHROMIUM_PATH` is still supported. No app media, vote logic, or playback assertions were changed.
- The progress test now checks the actual lightweight `user_tasks` summary and day-9 detail read, two targeted saved-response reads, no all-task read, and cache reuse on return/reopen. The retry browser test additionally covers day 17 through successful server-mocked completion.
- A dedicated focused run repeats these regressions and Auth/session tests in addition to the complete browser suite. The real backend and production remain outside test scope.

Run npm ci; npm run typecheck; npm test; npm run build; npm run audit:build; npm run test:future-letters:postgres; node scripts/test-admin-postgres.mjs; node --test tests/admin-recovery-link.node.test.mjs; npm run test:e2e -- --project=chromium --project=firefox --project=webkit (mock/local environment only). Do not use production URLs or secrets for tests. Record actual exit codes and CI results; don't equate tests added with tests passed.

In staging, exercise existing accounts with OTP, password, recovery link including uncertain save, reload, two tabs, revoked session, hook failure, HTTP 429 and temporary disconnect. Confirm ordinary users cannot issue admin recovery links. Exercise upload, replacement, cancellation, lost response, expired reservation, limit and cross-account RLS, and run cleanup dry-run. Verify task 17 completion, task 7 review, voting, saved progress, admin exports and letters. Tests with actual server RPCs are a release gate for the backend claims.

## Deployment and rollback

After CI green and staging approval only: record current prod commit and current symlink target, save existing build directory, get current main and review draft diff, then merge explicitly. Build the approved SHA with existing production build configuration. Upload assets to a new release directory on Yandex Cloud; verify index and manifest; use the existing atomic release switch, keeping old assets available for users with the previous SPA open. Verify the public domain serves the expected build. Do not run the legacy SpaceWeb deployment workflow (manual workflow_dispatch) for Yandex production.

No database migration, auth hook switch or Edge deploy is required by this draft. Rollback is the previous frontend release via the existing atomic symlink switch and verification. Do not clear browser sessions, modify auth.users, delete files or change the hook to roll back this frontend-only change. For future hook changes, separately record both old configured endpoints and settings, stage and test the new hook, then switch only the approved hook; revert to the old configuration immediately if login or refresh fails.

Smoke test on prod with one authorized test account after approval, not real mass mail or load tests. Check logs and pending counts, compare ready totals and user progress against the snapshot.
