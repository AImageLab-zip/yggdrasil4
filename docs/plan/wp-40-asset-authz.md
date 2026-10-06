# WP-40 · Asset authorization, audit scope and storage lifecycle

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-A)
- **Depends on:** WP-39
- **Spec:** §2 (roles, site scope), §6 (annotation lifecycle), §13 (crypto-shredding); `docs/architecture.md` §7, §8, §9
- **Findings:** M7, M10, the authorization sweep's coverage gap, and unconfirmed items 5, 6, 7 and 10 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

Annotators cannot delete assets that other people's annotations rely on, site-scoped members see no other site's audit content, the authorization sweep covers site scope, and nothing outlives a crypto-shred.

## Inputs from earlier WPs

- **M7 (medium), verified.** `apps/api/src/ygg_api/data/assets.py:297-306` (`_writing`) and `:503-522` (`delete_asset`): `annotations.write` plus site scope is enough to delete any derived asset; no authorship or reference check. `instance/retention.py:64-73` ignores `revisions.assets`. In the probe, the author could not delete the accepted annotation (409), another annotator deleted its labelmap asset (204), the annotation stayed accepted and the download answered 422.
- **M10 (medium), verified.** `projects/routes.py:314-322` lists the project audit chain without site filtering and `projects/audit.py:293` returns `reason`. A member scoped to site 1 gets 404 for a site-0 annotation but reads the reviewer's `audit-reason` ciphertext from `GET …/audit` and decrypts it with the project key; they also see site-0 object IDs and activity.
- **Sweep gap.** `apps/api/tests/test_authz_sweep.py` checks gates only, with random object IDs, the `active` status only and no site-scoped actor; M7 and M10 slipped through.
- **Pending ownership** is recorded on assets since WP-39.
- **Unconfirmed 5:** `purge.tombstone_orphans` (no project lock) racing an annotation that references a derived asset older than one day; `reset-identity` racing `admit`.
- **Unconfirmed 6:** `purge_project_task` gives up after 20 attempts, and nothing removes orphaned `p/{id}/` prefixes.
- **Unconfirmed 7:** Procrastinate keeps invitation and request email jobs for 72 h after a crypto-shred; a queued invitation may still be sent.
- **Unconfirmed 10:** `existing()` answers 409 or 403 for an ID taken in another project or site, instead of one answer.

## Scope

- **Derived assets:** deleting one that any live revision references is 409 `asset-in-use`; otherwise only its creator or an admin may delete it. Retention and `tombstone_orphans` skip referenced assets and take the project lock (or an equivalent check in the same transaction) so the race in item 5 cannot purge a newly referenced asset.
- **Audit scope:** store `site_id` on audit events about site-scoped objects (migration; backfill from the rows where they still exist). A site-scoped member's `GET …/audit` omits other sites' events (or at least their `reason` and object IDs: choose and record it in `docs/architecture.md` §7). Superadmin routes are unchanged (they never return reasons).
- **Sweep:** add a site-scoped annotator and real object IDs from another site to `test_authz_sweep.py`, and run the project-level gates for the other project statuses the API has; extend `GATES` where needed.
- **`reset-identity` vs `admit`:** check the race; serialize them (row lock) or prove it harmless, with a test.
- **Crypto-shred:** a daily reconciler deletes `p/{id}/` prefixes of projects that no longer exist (or whose purge gave up), audited in the instance chain; shredding cancels the project's queued email jobs, and the email tasks check at send time that the invitation or request still exists.
- **ID oracle:** an ID taken anywhere answers the same `id-taken` problem whatever project or site holds it; document that client-chosen UUIDv7s make this a confirmation of known IDs only.

## Out of scope

Upload binding (WP-39). Context binding of encrypted content (WP-47).

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- `test_annotations.py` (or a new `test_asset_authz.py`): another annotator's DELETE of the labelmap asset behind an accepted annotation is 409 `asset-in-use` (before: 204), and the annotation's download still works; the creator can delete their own unreferenced derived asset; retention leaves a referenced asset in place.
- `test_audit.py`: a site-1 member's `GET …/audit` contains no `reason` and no object of a site-0 annotation that was rejected with a reason (before: the reason's ciphertext is returned).
- `test_authz_sweep.py` with the site-scoped caller passes, and it fails if the M7 or M10 fix is reverted (show it once in the PR).
- `test_purge.py`: the reconciler removes an orphaned prefix; a queued invitation email of a shredded project is not sent.
- A test that `tombstone_orphans` does not purge a derived asset referenced by a revision written during the sweep.
- `make check` and `make e2e` are green; `make gen` has no drift.

## Handoff notes

*Written by the session that executes this WP.*
