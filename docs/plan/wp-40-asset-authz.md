# WP-40 · Asset authorization, audit scope and storage lifecycle

- **Status:** done-with-followups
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

**What exists**

- **Derived asset deletion** (M7), `apps/api/src/ygg_api/data/assets.py` (`delete_asset`): a derived asset that any revision (current or earlier) of a live annotation names answers 409 `asset-in-use`, whoever asks; otherwise someone other than its creator needs `members.manage` (or `processors.manage` for a processor's output), i.e. an admin. The reference check is `annotations.service.referenced(asset)` (an `EXISTS` over `annotation_revisions.assets`, GIN-indexed), shared with the purge.
- **Retention** (`instance/retention.py`): an asset row goes only when no remaining revision names it either.
- **Orphan sweep** (`instance/purge.py`, `tombstone_orphans`): finds the projects with candidates, then per project takes the project row lock (as annotation writes do), re-runs the check and tombstones (stamped `locked_now`), committing per project. It now commits itself.
- **Audit site scope** (M10): `audit_events.site_id` (migration `0013_audit_event_sites.py`, backfilled from patients, studies, series, assets, annotations and jobs that still exist; spec §4 updated). Not hashed. `audit.SITE_ACTIONS` lists the actions about a site's objects; `audit.append(..., site_id=)` is required for exactly those in a project chain (`ValueError` otherwise), and every call site passes it (data routes, assets, annotations, processors' jobs and outputs, lease expiry, the purge, `ygg-admin dev-processor-result`). `audit.list_chain(..., site_scope)` / `audit.in_site`: a site-scoped member's `GET …/audit` omits other sites' events entirely (and site-scoped actions without a site). The decision is recorded in `docs/architecture.md` §7.
- **Reconciler** (unconfirmed 6): `purge.reconcile_prefixes(db, storage, now, prefix, grace=)` and the daily task `instance.reconcile_storage` (04:23, queue `purge`). It lists `p/{id}/` prefixes (`Storage.list_prefixes`: objects and multipart uploads, delimiter `/`), purges those of projects this database deleted (a `project.delete` instance event) once the upload grace has passed, and records `project.purge` (new `AuditAction.PROJECT_PURGE`, no actor) in the instance chain only when it found something. Prefixes this database never knew are logged and left alone (the dev bucket is shared by several databases: the play worktree, `ygg_e2e`, test databases).
- **Emails after a shred** (unconfirmed 7): `actions.delete_project` deletes the project's `projects.send_invitation_email` jobs that are not `doing`, in the same transaction. The invitation task takes `project_id`, `user_id` and `invitation_id` and sends only if that membership still exists, is not removed and has the same invitation; `instance.send_request_email` takes `request_id` and sends only if the request still exists. Jobs queued before WP-40 carry none of these and are sent as before.
- **`reset-identity` vs `admit`** (unconfirmed 5): `admit` reads the membership and account `FOR UPDATE` (`members._member(..., lock=True)`, fresh attributes), so it serializes with an identity reset (which locks the account first): a reset that commits first makes the admission 409 `no-identity`.
- **ID oracle** (unconfirmed 10): `data.rows.existing` and the annotation create answer 409 `id-taken` for an ID in another project or another site (no more 403 `site-scope` there); `create_patient` checks the named site's scope before looking at the ID.
- **Sweep** (`tests/test_authz_sweep.py`): an `annotator+flags@site` actor in the bench; `refusal`/`check` know project statuses (`STATUS_ALLOWS`, 409 `project-status`; `FIRST_CHECKED` models the asset writes' `data.read`-first lock); `test_project_gates_in_every_status` (shell, keyed, read-only, archived, suspended); `test_other_sites_objects_stay_out_of_reach` builds a site-0 world in a `Lab` (source asset, a labelmap asset behind an accepted annotation, a rejected annotation, both with review reasons) and calls every project operation with those IDs in paths and bodies (`WORLD_BODIES`), as a site-1 annotator with every flag and as another annotator: the first must get no success on those objects and see none of their IDs or reasons in any answer; afterwards nothing in the world changed.

**Regression tests, and what they did on the unfixed code** (written first, run against `main`'s source at `b202d97`)

- `test_asset_authz.py::test_a_derived_asset_an_annotation_references_cannot_be_deleted`: another annotator's DELETE of the labelmap behind an accepted annotation answered **204**. Now 409 `asset-in-use` for the other annotator, the author and an admin; the download still works; an asset only an earlier revision names is in use too.
- `…::test_only_its_creator_or_an_admin_deletes_a_derived_asset`: another annotator's DELETE answered **204**. Now 403 (also for a reviewer); the creator and an admin get 204.
- `…::test_retention_keeps_a_referenced_asset`: retention **deleted** the row of a purged tombstone that a live revision names. Now kept.
- `…::test_the_orphan_sweep_waits_for_a_revision_written_meanwhile`: with a writer holding the project lock and an uncommitted revision naming a two-day-old mask, the sweep did not wait and **tombstoned** the mask. Now it waits for the lock and keeps it.
- `test_audit.py::test_site_scoped_members_see_only_their_sites_events`: the site-1 member's `GET …/audit` **contained** the site-0 patient, study, series, asset and annotation IDs (the sweep below shows the reasons leaked too). Now none; the member still sees its own site's and project-wide events, pages by `after`, and every stored event of a site action carries its site.
- `test_authz_sweep.py::test_other_sites_objects_stay_out_of_reach`: on `main`, two problems: the audit listing **showed** the site-0 IDs and both reason ciphertexts, and the labelmap asset was **deleted** by another annotator. With only the M7 fix reverted (the reference/creator check skipped) it fails with "Asset … deleted"; with only the M10 fix reverted (no `site_scope` in the listing) it fails with "showed another site's [...]: GET …/audit as site-1 annotator: 200". `test_project_gates_in_every_status` passed on `main` already (the gates were right; the test now guards them).
- `test_purge.py::test_the_reconciler_removes_a_deleted_projects_leftovers`: **no reconciler** (`AttributeError`). Now the deleted project's objects and multipart upload go (not before the grace), `project.purge` is audited once, a live project's prefix and an unknown project's prefix stay.
- `…::test_a_shredded_projects_invitation_is_not_sent`: the queued invitation job **stayed** after the shred (the test stopped there). Now gone, and the task with the old args sends nothing. `…::test_an_invitation_revoked_before_sending_is_not_sent`: the task **sent** after the revocation. `…::test_a_request_email_needs_the_request`: the task **sent** for a deleted request. Both now send nothing.
- `test_members.py::test_an_identity_reset_and_an_admission_do_not_interleave`: the admission **succeeded** (200) during an uncommitted reset, leaving an active membership wrapped to the cleared keys. Now 409 `no-identity`, the member waits for a key, no wrap.
- `test_data.py::test_an_id_taken_anywhere_gets_one_answer`: a site-1 uploader reusing a site-0 study's ID got **403 `site-scope`**. Now 409 `id-taken`, as for another project's ID.
- Changed expectations: `test_annotations.py::test_derived_assets` (the mask an earlier revision names is now `asset-in-use`; an unreferenced one is deleted instead) and `test_members.py::test_invite_keys_wrap_active` (the job's new arguments).

**Verification** (all run in this session)

- The regression tests above on `main`'s source first (all failed as described), then on the fix.
- `make check`: green (lint, typecheck, every Vitest suite: web 305, …; pytest **860 passed, 2 skipped**).
- `make e2e`: **61 passed, 2 skipped**.
- `make gen`: no drift (`openapi.json` and `schema.d.ts` regenerated for the changed route descriptions and committed).
- `uv run alembic check` after `ygg-admin migrate`: no pending operations.

**Deviations and decisions**

- **Other sites' events are omitted whole**, not redacted (the WP allowed either): object IDs, actors and times are site activity too. Site-scoped members therefore see `seq` gaps and cannot verify the chain; admins can. `AuditEventOut` does not expose `siteId` (no client needs it).
- **"Referenced" means any revision of a live annotation**, not only the current one, matching the purge's orphan rule: earlier revisions stay readable, so their assets must too.
- **"Admin" is a permission**, as `CLAUDE.md` requires: `members.manage` for members' assets, `processors.manage` for processors' (the precedent of `members.remove` and job cancellation).
- **The reconciler purges only projects this database deleted**, not every prefix without a project row: the shared dev bucket (and a restored database) would otherwise lose live data. Unknown prefixes are logged as a count.
- **Shredding deletes the invitation jobs** (rather than cancelling them), finished ones included, so the queue keeps no addresses or title of the shredded project.

**Follow-ups**

- The orphan sweep still selects by `created_at`, so a *pending* derived asset older than a day is tombstoned even if its creator just re-issued the slot (pre-existing; the abandoned-upload sweep, which counts from `updated_at`, already covers pending ones). Restricting orphans to `complete` assets would fix it.
- Email jobs queued before this deploy have no project, membership or request IDs: a shred does not remove them and they are sent as before (only matters for a queue that is non-empty during the upgrade).

**Gotchas**

- `audit.append` now raises `ValueError` for a project event of a `SITE_ACTIONS` action without `site_id` (and for a site on another action): a new site-scoped event must pass the object's site.
- `tombstone_orphans` commits per project; callers no longer commit after it.
- Tests that need a reconciler run must narrow `prefix` to their own project (`p/{id}`): the dev bucket is shared.
