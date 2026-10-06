# WP-74 · Keys UX: log-alert recovery, key-change history, index cache

- **Status:** todo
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

*Written by the session that executes this WP.*
