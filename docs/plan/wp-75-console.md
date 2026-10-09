# WP-75 · Console: request notices, session revocation, scale

- **Status:** done
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: console)
- **Depends on:** WP-43 (session revocation on reset); after WP-54g (the last export WP)
- **Spec:** §13 (superadmin console); `docs/architecture.md` §6, §7

## Goal

Superadmins learn about new project requests, can cut off a lost device without suspending its owner, and the console stays fast with many projects and long audit chains.

## Inputs from earlier WPs

- WP-32b, 33b: superadmins get no email about new project requests, and the inbox has no unread count.
- WP-32b, 33b: a superadmin cannot revoke a user's sessions or passkeys without suspending them; a lost device's passkey still signs in after an identity reset (WP-43 revokes sessions on reset but leaves passkeys).
- WP-33: the projects table loads every project at once; task completion shows manifest IDs (names may be encrypted); sites show as short IDs.
- WP-32: usage figures are correlated subqueries per project.
- WP-14: the project page's audit tab loads the whole chain.
- Superadmin routes answer plaintext metadata only (`CLAUDE.md` invariant).

## Scope

- **Request notices:** an email to superadmins (opt-out per account) when a verified request arrives, and an unread count in the console's navigation.
- **Revocation:** on a user's console page, "Sign out all sessions" and "Remove passkey" (each audited in the instance chain); an identity reset also offers to remove the user's passkeys.
- **Scale:** server-side paging and sorting of the projects table; usage figures from one aggregate query (or a cached materialization refreshed by the daily job); the project audit tab as an infinite query.
- **Names:** task completion shows plaintext task names when the manifest is plaintext and IDs otherwise, labelled as such; sites by name (sites are plaintext per spec §4).

## Out of scope

Institutional SSO (Phase 3).

## Acceptance

- API tests for the notice job, the revocation routes (and their sweep gates in `test_authz_sweep.py`), the paging and the usage query.
- E2E (`console.spec.ts`): a new request raises the unread count and sends one email (Mailpit); revoking a user's sessions signs them out in another browser context; removing a passkey stops it signing in.
- `YGG_PERF=1`: the projects page with 1,000 projects loads its first page under a stated bound (report it).
- `make check` and `make e2e` are green; the a11y sweep covers any new route.

## Handoff notes

**What exists**

- **Request notices** (`apps/api/src/ygg_api/instance/notices.py`, migration `0024`): `users.request_notices` (on by default) and `users.requests_seen_at` (spec §4's user-account row lists both). `POST /v1/project-requests` defers `instance.notify_request` (one job whatever the number of superadmins), which defers `instance.send_request_notice` per active superadmin with notices on; the send job re-checks the request and the recipient (dropped if the request is gone or the superadmin opted out, was suspended or demoted). Subject `New project request: <title>`, text with requester, institution, email and the console link `/admin/requests/<id>`. Routes: `GET /v1/admin/me` (`ConsoleSettings`: `requestNotices`, `unreadRequests` = pending requests newer than `requests_seen_at`), `PATCH /v1/admin/me` (`requestNotices`; an account setting, not audited), `POST /v1/admin/project-requests/seen` (204).
- **Revocation** (`instance/users.py`): `POST /v1/admin/users/{id}/sessions/revoke` (audited `user.sessions-revoke`), `DELETE /v1/admin/users/{id}/passkeys/{passkeyId}` (ends the sessions that passkey opened, deletes it, audited `user.passkey-remove`; 404 for another account's or a missing passkey), and `POST …/reset-identity` with an optional body `{removePasskeys}` (one `user.passkey-remove` per passkey after the `user.identity-reset`). Both new routes answer `AdminUserDetail` and refuse the caller's own account (409 `own-account`). Key slots of a removed passkey stay (only the owner can sign a bundle change).
- **Projects table** (`instance/usage.py`): `GET /v1/admin/projects?q=&status=&ids=&sort=&order=&offset=&limit=` → `AdminProjectPage {items, total}` (default sort `title`, case-insensitive; ties by slug; limit ≤ 500, default 50). `admin_projects(db, ids)` computes the page's usage in one statement: each figure is a grouped aggregate limited to the page's IDs and left-joined to `projects`; the last activity stays an index probe per project. Sorting by a figure joins only that figure's aggregate over all projects. The old correlated subqueries are gone (`exports.quota.used_bytes` is still the per-project form for quota checks; `_storage_parts` mirrors it grouped).
- **Names in the detail**: `AdminProjectDetail.taskNames` (`{id, name | null}` in manifest order; null when the manifest's name is an `encryptedText`) and `sites` (`{id, name}`).
- **Member audit listing** (`projects/routes.py`, `audit.list_chain`): `order=desc`, `before` and `action` (repeatable) on `GET /v1/projects/{id}/audit`. `audit.Order` and `audit.BeforeSeq` moved from `instance/audit_export.py` to `audit.py`.
- **Web** (`apps/web/src/admin/`): `AdminLayout` shows the unread count beside Requests (`consoleSettingsQuery`, polled every 60 s; screen readers hear "N unread requests"); `RequestsPage` marks the inbox seen whenever its list loads and has the "Email me when a new request arrives" checkbox (applied on change); `UserPage` gains "Sign out all sessions" (alert dialog; disabled without an active session), a "Remove" button per passkey (alert dialog) and the reset dialog's "Also remove their passkeys" checkbox (only when the account has passkeys); `ProjectsPage` pages on the server (pages of 50, Previous/Next, "1–50 of N projects", filters debounced 300 ms, a new filter or sort returns to page 1); `AuditPage` names project objects with one `ids` lookup per page of events (`projectSlugsQuery`) instead of loading every project; `ProjectPage` shows task names (or "<id> (task ID; the name is encrypted)") and site names (members' site column, audit objects). The member project page's Audit tab (`pages/Project.tsx`) is an infinite query (pages of 100, "Load older events"); `declarationsQuery` reads the latest `project.declare` through `latestEventQuery` (`action` filter) under the same query-key prefix, so existing invalidations still reach it.
- **Guides**: `console.requests` tour gains the notices step (`console-request-notices`); the user and projects tour texts mention the new actions and paging.
- **Docs**: architecture §6 (superadmin revocation) and §7 (paging by offset, aggregates, notices, users, audit listing), spec §4 user-account row, the install guide's superadmin section.

**Verification** (all run in this session)

- `make check`: green (pytest 1314 passed, 8 skipped; web 453 passed, 1 skipped, and every other suite).
- `make gen`: regenerated `apps/api/openapi.json` and `apps/web/src/api/schema.d.ts`; no other drift.
- API tests (`apps/api/tests/test_console.py`, new, 9 tests): the notice job (one email to the opted-in active superadmin, none to an opted-out one, a suspended one or a member; dropped when the request is deleted; the unread count rises, `seen` clears it, declining removes a request from it; opting out stops the next email), session revocation (both of the account's sessions 401, the account stays active and signs in again, audited, own account 409, unknown 404), passkey removal (the session it opened 401, the others 200, the soft authenticator's sign-in refused 400, second removal 404, audited), reset with `removePasskeys` (no passkeys left, sign-in refused, audit order) and without (passkey still signs in), paging (case-insensitive title order, offsets and total, `q` on title and slug with `%`/`_` literal, `ids`, status filter and sort, ties by slug, the same number of SQL statements for a page of 1 and of 4, unknown sort 422), `admin_projects` matching `admin_project` per project, task names hidden when encrypted, and the member audit listing (`order=desc`, `before`, `action`, unknown action 422). `test_superadmin.py::test_projects_table_and_detail` now checks every figure sorts the console project first with the same figures as unpaged, last-activity order, task names and site names. `test_authz_sweep.py` lists the five new operations as `Gate.SUPERADMIN`; the sweep passed.
- `YGG_PERF=1 uv run pytest apps/api/tests/test_perf.py -k console -s`: 1,001 projects (1,000 with 100 patients and 50 audit events each), first page of 50 by title 29 ms, by storage 21 ms, by patients 29 ms, by last activity 18 ms; the test's bound is 1 s.
- E2E `console.spec.ts` (`CI` off, `--retries 0`): 10 passed, the four new tests included (a new request raises the unread count and emails the superadmin once, the inbox clears the count, opting out stops the email; "Sign out all sessions" signs the user out in their own browser context while the account stays active; a removed passkey ends its session and is refused at sign-in ("The passkey was not accepted"); the table pages and sorts on the server), with axe on the inbox, the sign-out dialog and the remove-passkey dialog.
- Full `make e2e` (local, fresh `ygg_e2e`): 151 passed, 3 skipped, none flaky, in 8.6 min; the a11y route sweep included (no new routes).

**Deviations and decisions**

- **Unread is per superadmin, by time**: requests still `pending` that arrived after this superadmin last opened the inbox (one timestamp per account, no per-request read state). Opening the inbox reads them all; a request someone asked details about is no longer counted.
- **Offset paging** for the projects table (architecture §7): it sorts by figures that change, so there is no stable key to page after. Users and requests keep keyset paging.
- **One aggregate statement for the page** rather than a cached materialization: the perf run shows ~20–30 ms at 1,000 projects, so no daily refresh (and no stale figures) is needed.
- **Own account**: the console refuses revoking the caller's own sessions or passkeys (409 `own-account`), as for status; the Security and Passkeys pages serve one's own account.
- **`readOtp` (E2E)** skips notice emails (`NOTICE_SUBJECT`), which superadmins now receive between their code requests; `submitRequest` and `letters` moved from `requests.spec.ts` to `e2e/helpers.ts`.
- `ygg-admin reset-identity` keeps the passkeys (no option added); the console offers the choice.

**Follow-ups**

- A notice email per request may be many for an instance with many superadmins; a digest would need a schedule (not asked for).
- The instance audit page names only objects that are projects (by slug); user objects (`user.*` events) still show short IDs there.
- `ygg-admin reset-identity --remove-passkeys` if operators ask for it.

**Gotchas**

- `POST /v1/project-requests` now queues a job: API tests that run the worker on all jobs send notices to every superadmin in the test database (harmless; `run_mail_jobs` filters by task).
- The nav link's accessible name becomes "Requests N unread requests" while there are unread ones: Playwright's `getByRole("link", { name: "Requests" })` still matches (substring), `exact: true` would not.
