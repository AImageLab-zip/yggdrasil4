# WP-14 · Projects UI and project keys

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-08, WP-10, WP-11
- **Spec:** §2, §8 (recovery option D, "Recovery: re-share only" badge), §9 (invitations); `docs/architecture.md` §4.5, §4.7

## Goal

Members see their projects, and their crypto worker holds the project's epoch keys after verifying the signed log. Every later client WP decrypts through what this WP adds. (G1 split the original WP-14: the members page and key re-share are WP-14b.)

## Inputs from earlier WPs

- Routes: put project routes under the pathless `keysRoute` in `apps/web/src/router.tsx`, as lazy chunks; replace `pages/Home.tsx` (WP-07, WP-08).
- Worker: `crypto/service.ts` holds the identity; add key operations behind `requireUnlocked()`. The worker never calls the API: the page fetches and hands over ciphertext (WP-08). `@yggdrasil/crypto` provides `replayLog`, `adminSet`, `verifyEpochRecord`, `openEpochChain`, `epochSecret`, `deriveObjectKey`, `openSmallObject` (WP-03).
- API: `GET /v1/projects`, `GET /v1/projects/{id}`, `GET …/log?after=`, `GET …/wrap` (the caller's newest wrap plus chain entries), `GET …/secrets`, `GET …/audit`, `GET /v1/me/invitations` (WP-09, WP-10, WP-11). `LogState` uses `Map` and `Uint8Array`, which structured clone handles (WP-03).
- The seed project `seed-demo` (`make seed`) has two admins, an annotator scoped to one site, a manifest and a `deid-uid` secret; recovery codes are in `.seed/users.json` (WP-11).

## Scope

- **Project list and overview:**
  - status, the user's role and site, badges (including "Recovery: re-share only"), and an entry point to the wizard (WP-15) for `shell` and `keyed` projects;
  - pending invitations from `GET /v1/me/invitations`, with the "awaiting key" state explained.
- **Log verification in the worker:** replay the project's signed log, pin the root (TOFU) on first contact, and keep the replayed `LogState` per project. A changed root, a fork or a rollback of the pinned head raises an alert and blocks key operations for that project.
- **Trust store:** pinned roots, log heads and seen member keys (needed by WP-14b's auto-wrap policy), kept in IndexedDB encrypted under a key derived from the identity, so it works on untrusted devices too. Never plaintext.
- **Epoch keys in the worker:** open `GET …/wrap` with `openEpochChain`, check every key against the log, and keep them per project. Expose only operations: derive an object key and open or seal small objects for an object ID. No key leaves the worker.
- **Project texts:** decrypt `protocol`, `notes` and project secrets for display.
- **Audit tab:** events from `GET …/audit`, with reasons decrypted client-side.
- Add `Table` to `packages/ui` if the list needs it.

## Out of scope

- The members page, invitations, removals and key re-share (WP-14b).
- The wizard (WP-15, WP-16).

## Acceptance

- Unit tests (worker, `fake-indexeddb`): log replay with root pinning, alerts on a changed root and on a forked or rolled-back log, wraps opened through a chain after a rotation, a key that does not match its epoch record refused.
- Playwright: a seeded member opens the project overview and sees the decrypted secret and protocol; a pending invitee sees the invitation and no project data.
- axe on the new pages, both themes.
- `make check` is green.

## Handoff notes

**What exists**

- **Worker (`apps/web/src/crypto/`):**
  - `service.ts` gained the project operations, all behind `requireUnlocked()`: `logCursor(projectId)` (where the page fetches `GET …/log?after=` from: just before the pinned head, 0 on first contact), `syncLog(projectId, entries)` → `LogStatus` (`{alert}` or `{alert: null, head, root, epoch, admins}`), `openWrap(projectId, wrap)` (`openEpochChain` against the verified log; returns the epochs held), `openSmall(projectId, epoch, {type, objectId, revision?}, sealed)` and `sealSmall(projectId, object, plaintext)` (current epoch; returns `{epoch, sealed}`). Object keys are derived inside the worker and wiped after use; epoch keys and secrets live in memory per project and are wiped on lock or when another identity unlocks. New error codes: `log-unverified`, `log-alert`, `log-stale`, `no-epoch-key`.
  - `continueLog` (in `service.ts`) is the pinning logic: no state → full replay, root pinned (TOFU; a failing first contact throws and pins nothing); otherwise the record at the pinned head must be present (`rollback` if the log ends before it) and identical (`root-changed` at seq 1, else `fork`); new records must chain on the head (`fork`) and replay (`invalid`). An alert is stored and returned by every later sync: key operations stay blocked in that browser.
  - `trust.ts`: the trust store, IndexedDB `ygg-trust` (store `entries`, key `[userId, id]`, value `{userId, id, enc}`); entries are `trust-store` small objects under `trustStoreKey(identity, userId)`. Per project: `{state: LogState, alert}`; per account (id = user ID): seen member keys `Map<userId, hex(x25519‖ed25519)[]>`, updated after every successful sync. An entry that does not open (an earlier identity) reads as absent. JSON codec keeps `Map` and `Uint8Array`.
  - `idb.ts`: the shared IndexedDB helper (`database(name, store, keyPath)`); `deviceKeys.ts` uses it too.
- **`packages/crypto`:** `trustStoreKey` (`HKDF(identity secret, info = "YGG1 trust-store" ‖ userId)`), specified in specs/ygg1 §10.1. specs/ygg1 §4 registers `project-text` (protocol, notes) and `trust-store`, and the `audit-reason` object ID is now the `EncryptedText` ID (changelog in `specs/README.md`).
- **Page (`apps/web/src/projects/`):** `data.ts`: `projectsQuery`, `projectQuery`, `invitationsQuery`, `sitesQuery`, `secretsQuery`, `auditQuery` (all pages, newest first), **`projectKeysQuery(projectId)`** (log → worker → wrap → worker; `no-wrap` → no keys) and **`openedQuery(projectId, text, type)`** (awaits the keys, returns plaintext bytes); `asText`, `asHex`. `ProjectBadges.tsx`: status, role, site, "Recovery: re-share only". `crypto/keys.ts` exports **`KEYED`**: the query-key prefix for anything that came out of project keys; `lockKeys` removes those queries.
- **Pages and routes** (under `keysRoute`): `/` → `pages/Projects.tsx` (replaces `Home.tsx`: invitations with the `invited`/`awaiting_key` explanation, project cards, "Set up" for admins of `shell`/`keyed` projects); `/projects/$projectId` → `pages/Project.tsx` (badges, alert or "key not shared yet" notice, tabs Overview — protocol, notes, secrets as hex, signed-history summary, recovery text — and Audit — `Table` with decrypted reasons; 404 → "No such project…"); `/projects/$projectId/setup` → `pages/ProjectSetup.tsx`, a placeholder for WP-15.
- **`packages/ui`:** `Table`, `TableHeader`, `Column`, `TableBody`, `Row`, `Cell` (React Aria grid), with tests and a gallery entry; `buttonClasses` is now exported (links styled as buttons).
- **Seed:** `make seed` also sets an encrypted protocol and notes on `seed-demo`. `YGG_SEED_DIR` moves its output (recovery codes, server log).
- **E2E:** a Playwright setup project (`e2e/seed.setup.ts`) runs the seed on `ygg_e2e` into `.seed/e2e` before the suite; `e2e/seeded.ts` has the seeded accounts, `signInSeeded(page, email)` (recovery-code unlock) and `inviteToSeed(email, role)` (Ada signs and posts an invitation from Node). `e2e/axe.ts` holds `expectNoViolations` (moved from `a11y.spec.ts`). `e2e/env.ts` raises `YGG_OTP_REQUESTS_PER_EMAIL` for the shared seeded accounts. The `e2e` workflow now also triggers on `plugins/`, `specs/`, `sdk/` and `scripts/`.

**Tests:** Vitest `src/crypto/projects.test.ts` (11, node + `fake-indexeddb`): first contact pins the root and a reloaded worker continues from the stored head; the store is ciphertext and another identity reads nothing; alerts for a changed root (persisted across reloads, blocks `openWrap`), a rewritten head, a non-continuing record, a rollback, and a record signed by a non-admin; a failing first contact pins nothing; a wrap opened through its chain after a rotation (epoch-1 text opens, new text sealed under epoch 2, key bound to the object ID); a swapped epoch key refused (`rejected`); keys need a verified log and are dropped on lock. `keys.test.ts`: `trustStoreKey` against node's HKDF. `packages/ui`: Table (keyboard, empty state, axe). Playwright `e2e/projects.spec.ts` (serial): Chiara sees badges (Active, Annotator, Site: Bologna, recovery), the decrypted protocol, notes and `deid-uid` secret, the verified-history summary and the audit table, axe in both themes on overview, audit and list; a fresh invitee sees "Awaiting key", no projects, and "No such project" at the project URL, axe on that page.

**Verification:** `make check` green (Vitest web 40, crypto 176, ui 32, …; pytest 592). `CI=1 playwright test --repeat-each 2 --retries 0`: 37/37. `make gen`: no drift. `make seed` on the dev database added the texts.

**Decisions and deviations**

- **Key operations, not keys:** the worker exposes `openSmall`/`sealSmall` for derived-mode small objects; WP-19 adds asset and row decryption (including `sealed` rows) next to them.
- **Cursor at head − 1** lets the worker tell a rollback (record missing) from a fork (record different) with one request; the server's `after` paging does the rest.
- **Alerts are permanent per browser** (spec §14.2: never re-pin silently). There is no UI to clear one yet (follow-up).
- **Seen keys** are recorded from every verified log (all members, the user included); nothing reads them yet.
- **E2E seeds through the seed script** rather than ad hoc fixtures, so later viewer WPs find the same synthetic data in `ygg_e2e`.
- **Audit actors** show "You", "System" or a short user ID: members' emails need `usage.read`, which the members page (WP-14b) brings.

**Follow-ups**

- **WP-14b:** read seen keys from the trust store for the auto-wrap rule (add a worker operation such as `keySeen(userId, x25519, ed25519)`; record keys seen in the members list too); signing records needs the identity's Ed25519 key in the worker (add a `signRecord` operation that replays first); show key changes from the log; actor names in the audit tab from the members list; rotate with wraps to `recipients` of the worker's replayed state.
- **WP-15:** replace `pages/ProjectSetup.tsx` (route `/projects/$projectId/setup` and both "Set up" links exist).
- **WP-19:** decrypt rows and assets in the worker beside `openSmall`; cache under `KEYED`.
- **Alert recovery:** a way for a user to drop a project's pinned state after verifying with an admin (safety codes), with a clear warning; until then an alerted project stays blocked in that browser (clearing site data resets it).
- **Audit paging:** the tab loads the whole chain; switch to an infinite query when chains grow long.

**Gotchas**

- **Playwright's Node side must `await ready()`** before using `@yggdrasil/crypto`; otherwise libsodium calls fail inside `openSmallObject`, which reports `authentication-failed`.
- **Seeded accounts in E2E:** two concurrent sign-ins of one address can read each other's Mailpit codes; keep specs that sign them in serial in one file (`projects.spec.ts`). An untrusted seeded session locks on reload: navigate in-app.
- **`.seed/e2e/users.json` must match `ygg_e2e`:** if you delete that directory, drop the database too (the seed refuses accounts that have keys but no stored code).
- The overview enables `projectKeysQuery` only after the project loads, so non-members never fetch the log.
