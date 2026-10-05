# WP-33 · Superadmin console I: projects, health, audit

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-07, WP-32
- **Spec:** §13 (superadmin console); `docs/architecture.md` §6, §10

## Goal

The superadmin console for projects, instance health and the audit log. (G1 split the original WP-33; the request form, inbox and users are WP-33b.)

## Inputs from earlier WPs

- The console mounts under the same `app` guard; `me.isSuperadmin` is in `meQuery`; a superadmin's OTP session is redirected to `/passkeys` (WP-07).
- WP-32: usage, health, actions, crypto-shredding and audit export endpoints.
- `packages/ui` gains `Table` (sortable, filterable) and `Meter` here if earlier WPs did not add them. Charts follow the dataviz skill.

## Scope

- **Console routes:**
  - projects table (sortable, filterable);
  - project detail with charts;
  - instance health;
  - actions with confirmation dialogs (quota, read-only, archive, delete with typed confirmation);
  - audit log viewer and export.

## Out of scope

Requests, users and the public form (WP-33b); the landing page (WP-35).

## Acceptance

- E2E: a superadmin sets a project read-only and the project's members can no longer upload; deleting a test project removes it from the table.
- axe reports zero violations on the console pages, both themes.
- `make check` is green.

## Handoff notes

**What exists** (`apps/web/src/admin/`, routes in `src/router.tsx`)

- **Routes:** `adminRoute` (`/admin`, under `appRoute`, not `KeyGate`: the console reads only plaintext and needs no keys) with a guard that sends non-superadmins to `/`. `/admin` redirects to `/admin/projects`; `/admin/projects/$projectId`, `/admin/health`, `/admin/audit`. Each page is a lazy chunk; `AdminLayout.tsx` is the frame (heading, section nav with `data-guide="console-nav-*"`).
- **`data.ts`:** `adminProjectsQuery` (all pages of 1,000), `adminProjectQuery(id, days)`, `healthQuery` (refetched every 30 s), `instanceAuditQuery` and `projectAuditQuery(id)` (infinite, newest first, `before` cursors), `actorQuery(userId)` (email through `GET /v1/admin/users/{id}`, null on 404 for processors and deleted accounts), `statusActions(project)` (the transitions `ygg_api.instance.actions` allows from each status), `setStatus`, `updateQuotas`, `deleteProject` (drops the row from the cached table), `downloadAuditExport(projectId?)` (Blob URL download, architecture §4.7). Every action invalidates the `["admin"]` prefix.
- **`ProjectsPage.tsx`:** the sortable table (every column; client-side `sortProjects`, `filterProjects` by title/slug text and status), storage as text plus a `Meter`, pending members, failed jobs in red, the recovery badge (`RecoveryCell`: warn below two key-holding admins; "not keyed yet" at epoch 0).
- **`ProjectPage.tsx`:** header (status, recovery, created, manifest version, epoch), `ProjectActions`, tabs Usage (count tiles, quota meters, active-user tiles for 7 and 30 days, uploads and new annotations per day with a 30 days / 90 days / 1 year period, storage by modality entry and role, task completion meters), Members (emails, roles, state, site, joined, last sign-in, last seen), Processors and jobs, Audit log (export and the chain; actors and objects named from members, processors and the slug).
- **`ProjectActions.tsx`:** Quotas (GiB, members, processors), Set read-only / Make active / Archive / Suspend / Resume (only those the current status allows, each with a dialog saying what it does), Delete (alert dialog; the button stays disabled until the slug is typed exactly; then back to the table with a toast).
- **`HealthPage.tsx`:** overall status, database, storage and SMTP probes with latency, queue (live workers, due, scheduled, running, oldest due, failures in 24 h), email jobs in 24 h, migrations, version; "Check again".
- **`AuditPage.tsx` / `AuditTable.tsx`:** the instance chain, newest first with "Load more", and its export. Reasons never reach the page; an event with one shows "Encrypted".
- **`charts.tsx`:** `DailyColumns` (columns over days, `ash-500`, 4 px rounded tops, 2 px gaps and at most 24 px wide, hairline grid at clean ticks via `niceMax`, a `slider` over days for the keyboard readout with a hover tooltip, "Show as table"), `BarList` (horizontal bars with the value at the tip), `StatTile`, `lastDays` and `fillDays` (the API's activity rows are sparse). `format.ts`: `formatBytes` (binary units, as quotas default to 100 GiB), `GIB`, `formatWhen`.
- **`@yggdrasil/ui`:** `Meter` (+ `meterTone`; fill accent, then warning from 80 %, error at the limit, track a lighter step of the same hue) and sortable `Column`s (direction arrows; the caller sorts). Gallery entries and component tests for both.
- **Shell:** the header shows a Console link for superadmins (icon only on phones); a superadmin lands on `/admin` after signing in (`SignIn.tsx`) and after "Sign in with the new passkey" (`Passkeys.tsx`).
- **API (small, for the viewer):** `GET /v1/admin/audit` moved to `instance/audit_export.py` and now returns `ChainEventOut` (`hasReason`, no `reason`), like the project listing; both take `order=desc` and `before` for newest-first pages (`chain_page`). `test_superadmin.py` covers it.
- **Tests:** `src/admin/admin.test.tsx` (sorting, filtering, status actions, day filling, axis maxima, bytes, the chart's keyboard readout, table view and axe). E2E `e2e/console.spec.ts`: read-only (the member's upload link disappears, `/upload` refuses, the server answers 409 `project-status` to a data write, the change is in the project's audit tab), deletion (typed slug, gone from the table after a reload, `project.delete` at the top of the instance log), quotas, non-superadmins redirected, and axe in both themes on the table, the detail (usage with the chart table open, every tab, the quota and delete dialogs), health and audit pages. `e2e/passkeys.spec.ts` now expects `/admin/projects` after the superadmin's passkey sign-in.

**Verification:** `make check` green (pytest 789 passed, 1 skipped; Vitest ui 41, web 157 and the other suites). `make gen` regenerated `apps/api/openapi.json` and `apps/web/src/api/schema.d.ts`. `CI=1 playwright test e2e/console.spec.ts`: 6 passed (seed setup included). The full suite (`CI=1 playwright test --retries 0`) ran three times on a loaded machine (load average about 10): the first run failed only the console specs (fixed since), the next two failed two other specs each by timeouts (`projects.spec` seeded member, `upload.spec`, `members.spec` removal); those specs pass when rerun on their own (`upload`, `projects`, `console`: 16 passed; `members`, `projects`, `passkeys`: 16 passed). The ash-500 chart colour passes the dataviz validator on the light (`#ffffff`) and dark (`#151c1a`) surfaces; screenshots of every page were checked in both themes and at phone width.

**Deviations and decisions**

- **Newest-first audit pages** needed a backend addition (`order`, `before`): the chain is append-only and long-lived, and an oldest-first viewer would open on the instance's first day. The instance listing also stopped returning `reason`, as architecture §7's plaintext-only rule says (no instance event carries one today).
- **The console sits outside `KeyGate`:** superadmins hold no project keys and the console never needs them.
- **Binary units** (GiB) for storage, matching the 100 GiB default quota.
- **Status dialogs** confirm every change, not only deletion; deletion additionally needs the typed slug.
- **The passkey upgrade keeps the `me` query** (removes every other query) instead of `queryClient.clear()`: clearing left the shell's observers on the removed query's data, so the header still saw the OTP session (no Console link) until a reload.

**Follow-ups**

- **WP-33b:** add Requests and Users to `AdminLayout`'s nav (`NavLink` takes the path); `actorQuery` already resolves user IDs; reuse `ProjectActions`' dialog pattern and `AuditTable`.
- **Later:** the projects table loads every project at once (fine for hundreds; page or virtualize beyond); task names in completion are manifest IDs (names may be encrypted); site IDs show as short IDs (the console has no sites listing).
- The full E2E suite's timing on a loaded machine: several specs run close to the 30 s default (CI retries once).

**Gotchas**

- axe (4.13) reports `aria-allowed-attr` on React Aria's `Meter`, which renders `role="meter progressbar"`; `Meter` therefore renders `role="meter"` itself.
- 365 columns with 2 px gaps do not fit in a card: `DailyColumns` positions bars absolutely with `clamp(1px, 100% / n - 2px, 24px)`.
- TanStack Link marks the active nav link with `aria-current="page"`; the nav styles key on it.
