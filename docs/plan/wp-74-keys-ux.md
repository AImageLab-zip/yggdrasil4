# WP-74 · Keys UX: log-alert recovery, key-change history, index cache

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: keys)
- **Depends on:** WP-50 (corrupt trust entries alert); after WP-54g (the last export WP)
- **Spec:** §8; `specs/ygg1/README.md` §10.1, §10.3, §14.2, §14.3, §15; `docs/architecture.md` §4.5, §5

## Goal

A member whose browser raised a log alert has a safe way out, every key change the log records is visible with its signer, and a project the member left stops occupying their device.

## Inputs from earlier WPs

- WP-14, 14b, 37: there is no UI to drop a project's pinned state after verifying with an admin, so an alerted project stays blocked in that browser for good.
- WP-14b, 37: YGG1 §14.3 says clients SHOULD show every replayed key change and its signer; the worker keeps only the state.
- WP-19: the index cache of a project the member left is never dropped (`dropIndex` exists in the worker, but no page calls it on 404), and the whole index is re-serialized after each changing sync.
- WP-50: a trust entry that cannot be opened now raises an alert instead of re-pinning silently.

## Scope

- **Alert recovery:** the alert screen explains what happened and offers "Reset trust for this project" only after the member compares a safety code (YGG1 §15) with an admin they know, entered or confirmed in the dialog; the reset re-pins from `seq` 1 and is recorded locally (date, admin). Without the comparison the project stays blocked.
- **Key-change history:** the worker keeps, per project, the replayed key changes (member keys, epochs, processors, role changes) with their signer and time, in the encrypted trust store; the members page shows them per member and per project.
- **Index cache:** on 404 for a project (left, removed or deleted), drop its index cache and trust state after telling the user; persist the index incrementally (changed rows only) instead of re-serializing it whole.

## Out of scope

Trusted-device approval (Phase 2 item 14).

## Acceptance

- Vitest: the reset requires a matching safety code and re-pins; a mismatched code keeps the block; the history lists the signer of each change in a replayed vector log (`keys-log.json`).
- E2E (`keys.spec.ts`): force an alert (tamper with the pinned head in the test database), compare the code, reset, and use the project again.
- E2E: after removal from a project, its index cache is gone from IndexedDB on the next visit.
- `YGG_PERF=1` index check: a sync that changes one row of 100,000 writes only a small delta (report the bytes written).
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Worker** (`apps/web/src/crypto/service.ts`, `trust.ts`, `keyChanges.ts`):
  - `ProjectTrust` is now one shape: `state` (null when `unreadable` or after a 404), `alert`, `pin` (root and head kept after a 404), `history` (`KeyChange[]`), `resets` (`TrustReset[]`). `continueLog` returns `{ state, history }` or an alert; `keyChanges(entries, state)` lists genesis (`founded`), `admitted`, `key-changed`, `role-changed`, `removed`, `invitation-revoked`, `epoch`, `processor-registered`, `processor-removed` with `seq`, `signer`, `subjectId`, `role`, `epoch`, `keys` (hex of `x25519 ‖ ed25519`) and the server's `loggedAt`.
  - `resetTrust(projectId, entries from seq 1, { userId, email?, code })`: only while an alert stands (`no-alert`); replays as a first contact (`reset-refused` if it does not replay or `userId` is no admin there); the code must equal `safetyCode(own keys, that admin's keys in the new log)` digit for digit (`safety-code-mismatch`, nothing changes); then pins, records the reset (date, admin, alert, head) and keeps the old resets.
  - `keyHistory(projectId)` → `{ changes, resets }` (readable while alerted); `memberSafetyCode(projectId, userId)` (the admin's side, from the verified log).
  - `forgetProject(projectId)` → whether anything was deleted: index parts, the replayed state (keeps `pin` and a standing alert and the resets), the in-memory keys. A return replays from `seq` 1 and must match the pin (`root-changed`, then `rollback`/`fork`).
  - `logCursor` is 0 for a pin-only entry and for a state without `history` (entries pinned before WP-74): the prefix up to the head is replayed against the pinned root and head hash to rebuild the history.
  - Index cache (`indexCache.ts`, IndexedDB `ygg-index` version 2, store `parts`, key `[userId, projectId, part]`): `saveIndex` (snapshot, returns bytes written or null on an untrusted device), `saveIndexDelta` (bytes, `"snapshot"` when the page must write a whole one, null), `loadIndex` → `{ snapshot, deltas } | null`, `dropIndex`. Part plaintext = generation (16 bytes) ‖ u32be part ‖ the page's bytes, AAD as YGG1 §10.3 (no spec change: the plaintext format is the client's own).
- **Index** (`data/projectIndex.ts`, `data/sync.ts`): `ProjectIndex.takeDelta()`, `applyDelta()`, `markKept()`; `keepIndex(projectId, index)` writes a delta or a snapshot and drops the cache if a write fails.
- **API:** `GET /v1/projects/{id}/admins` (`members_list_admins`, `project.read`: active admins with keys, `ProjectAdmin` = email and `PublicKeys` with `userId`); `LogEntry.loggedAt` (`signed_log.created_at`). Gate in `test_authz_sweep.py`.
- **Web:** `projects/trust.ts` (`adminsQuery`, `keyHistoryQuery`, `resetTrust`, `forgetProjectQuery`); `KeyNotice` takes `projectId` and has the "Reset trust for this project" button and dialog (`reset-trust`, `reset-trust-dialog`, `reset-trust-code`, `reset-trust-error`); `projects/KeyHistory.tsx` (`KeyHistory`, `TrustResets`; anchors `key-history`, `key-change` with `data-kind`, `trust-resets`); `projects/ProjectForgotten.tsx` in the not-found branch of Project, Workspace, Members, Processors, Upload, ProjectSetup and Export (`project-forgotten`). Members page: Actions → Safety code (`safety-code-dialog`) and Key history (`key-history-dialog`), and a Key changes section (`key-changes`). Overview: this browser's resets under "Signed history". Tours: `project` (log-alert), `members` (key-changes).
- **E2E helpers:** `operatorSql` moved to `e2e/helpers.ts`; `FreshProject.remove(member)` (removal + rotation) and `FreshProject.forkHead()` (rewrites the last record, an invitation, in the database).

**Tests**

- Vitest `src/crypto/trust.test.ts`: the reset needs a matching code and re-pins (persisted after a reload, the log continues); a wrong code or a non-admin keeps the block; an `unreadable` entry is recovered the same way; the history of `keys-log.json` lists every key change with its signer (both admins), kinds, keys and `loggedAt`; a pre-WP-74 entry rebuilds its history from `seq` 1; forgetting keeps root and head (`rollback`, `root-changed` on a forged return; the same history continues). `data.test.ts`: index cache snapshot/deltas, another tab's write, the half-snapshot limit, broken runs dropped, ciphertext only; opt-in `YGG_PERF=1` one-row delta of a 100k index.
- E2E `keys.spec.ts`: "a log alert is reset after comparing the safety code with an admin" (fork via `forkHead`, wrong code refused, right code resets, secret decrypts, reset listed, survives a reload, axe on the alert and dialog); "a project the member was removed from leaves no index cache". `members.spec.ts`: Safety code and Key history dialogs (axe), the Key changes section.
- pytest `test_members.py::test_invite_keys_wrap_active`: `…/admins` for members (404 before), `loggedAt` on log entries.

**Verification** (this session)

- `make check`: green (pytest 1305 passed, 7 skipped; web 453 passed, 1 skipped; the other suites).
- `YGG_PERF=1 pnpm --filter @yggdrasil/web exec vitest run src/crypto/data.test.ts -t index`: a 100,000-row snapshot writes **41,416,907 bytes**; a sync changing one row writes a **538-byte** delta (indexing 100k rows: 1.5 s).
- `make e2e` (fresh `ygg_e2e`): 146 passed, 3 skipped (opt-in), 1 failed: the new reset test clicked the admin picker before `…/admins` had loaded (an empty list under load). The picker is now disabled until the list arrives; `keys.spec.ts --repeat-each=2` then passed (21 of 21), as did `members.spec.ts` and `binding.spec.ts` run alone.

**Deviations**

- On 404 the trust entry is not deleted outright: the pinned root and head (and a standing alert) stay, so a server answering 404 cannot turn the next visit into a first contact (TOFU again). Everything else (index, state, history) is deleted. Recorded in arch §5.
- The reset dialog asks the member to type the code the admin reads (not a "codes match" confirm), so the worker can check it; the admin reads it from the new Members → Safety code action.
- `loggedAt` (server time, not signed) is the "time" of a key change; records carry no time.

**Follow-ups**

- Non-admin members have no page listing the project's key changes (the overview shows only resets); the members page is admin-only. A read-only history on the overview could come with WP-77 (UX polish).
- Projects that disappear from the list without being visited again keep their cache until visited (cleanup runs on 404 only, as scoped).
- Threat model §7 lists Phase 1b changes up to WP-50; WP-78 should add WP-74 (alert reset, pin kept on 404).

**Gotchas**

- `ProjectTrust.state` may be null without an alert only for a pin-only entry; `statusOf` throws `log-unverified` on it, so only `sync`/`reset` results reach the page.
- `ygg-index` went to version 2: old single entries are dropped on upgrade (rebuilt by the next sync).
- `forgetProject` runs in the per-project `serialized` queue; a page that calls it while a sync of the same project is in flight sees it after that sync.
