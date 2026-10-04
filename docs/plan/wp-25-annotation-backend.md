# WP-25 · Annotation backend

- **Status:** done-with-followups
- **Phase:** 1 — MVP *(may run alongside WP-19 to WP-24)*
- **Depends on:** WP-09, WP-11
- **Spec:** §4 (Annotation and Asset rows), §6 (envelope, lifecycle and versioning), §11 (blocked manifest changes), §12 (queue, progress); `docs/architecture.md` §7, §8

## Goal

The annotation API: append-only, versioned records with encrypted payloads, the review workflow, progress counts and the "next item" queue, plus derived assets for dense annotation data.

## Inputs from earlier WPs

- Contracts (WP-01): `annotation/envelope-v1` (task ref `task@manifestVersion`, type, `target {kind, id}`, provenance, status, revision, created, modified) and `annotation/payload-v1`; region-level tasks target `{kind: "annotation"}`; the annotation rules in `specs/README.md` (the server checks the envelope rules; body and selector are ciphertext). Payloads are `annotation-payload` small objects bound to the annotation ID and revision (specs/ygg1 §4).
- Hooks (WP-09): `manifests.orphan_problems()` returns `[]` until this WP. Authorization with `allowed(Permission.ANNOTATIONS_WRITE | ANNOTATIONS_REVIEW)`; audit with `audit.append`.
- Data (WP-11): `scoped(model, access)` for every query, tombstones in `deleted_at`, `epochs.check_current` for the `stale-epoch` check, writes under `allowed(..., lock=True)`. Series store `modality` and `plugin` without checking them against the manifest yet (WP-11 follow-up, handed here).
- Derived assets (G1, `docs/architecture.md` §8): this WP adds the asset role column and the member path; WP-29b uses it for processors.

## Scope

- **Records:**
  - plaintext envelope fields: client-generated UUIDv7 ID, target, task ref, type, author (user or processor), status, revision, timestamps;
  - the encrypted payload with its epoch and key mode (`sealedKey` for processor-written ones);
  - targets checked to exist, be live, and lie in the caller's site scope; the task to exist in the named manifest version with that type and level.
- **Revisions:** every edit appends a new revision; old revisions are immutable.
- **Status transitions** with permissions:
  - annotators: draft → submitted;
  - reviewers (flag) and admins: accepted or rejected, with an encrypted reason (`EncryptedText`);
  - processors: `proposal`, unless the task auto-accepts (the insertion path WP-29b calls).
- **Per-reader uniqueness:** one active annotation per task, target and reader.
- **Derived assets:** a plaintext `role` column on assets (`source | derived`, added to spec §4), excluded from the series' `asset_count`, `total_bytes` and listings; members create them through the asset routes for a target series; an annotation body's referenced assets must be derived, complete and filed under its target.
- **Series checks:** a series' `modality` must name a manifest entry and `plugin` its plugin (WP-11 follow-up).
- **Manifest edits:** implement `orphan_problems` (tasks, options and levels in use).
- **Progress counts** per task and status, for the project UI and the superadmin console.
- **Next-item queue:** an endpoint returning the next target that lacks the caller's annotation for a required task, scoped by site.

## Out of scope

UI (WP-26 onward), processor results (WP-29b) and multi-reader consensus (Phase 2).

## Acceptance

- Tests cover the transition and permission matrix, revision immutability, site scoping, queue ordering, the counts, derived assets (role, counts, listing) and orphan blocking.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

**What exists** (`apps/api/src/ygg_api/`, migration `0006`)

- **`annotations/models.py`:** `annotations` (client UUIDv7 `id`, project, site, `target_kind` + `target_id`, the target's `patient_id`/`study_id`/`series_id`/`asset_id` with composite FKs to the hierarchy, `task_id`, `type`, `author_user_id` xor `author_processor`, `status`, current `revision`, `reviewer_id`/`reviewed_at`/`review_reason` (`EncryptedText`), `deleted_at`) and `annotation_revisions` (PK `(annotation_id, revision)`; `task_version`, the `status` written, `method`, `processor_version`, `job_id`, `parameters_hash`, `derived_from[]`, `assets[]`, `payload` + `epoch` + `key_mode` + `sealed_key`, `created_at`). A trigger refuses any `UPDATE` of a revision (deletes stay possible for purges). Partial unique indexes: one live annotation per task, target and user (or processor). Enums `AnnotationStatus`, `TargetKind`, `Method`.
- **`annotations/service.py`:** the shared write path: `Scope`, `Target`, `Payload` (≤1 MiB `annotation-payload` small object), `locate` (live target in scope → `Placement`), `check_task`, `check_assets`, `check_derived_from`, `check_reader_free`, `insert`, `tombstone(db, *where)` (also tombstones region annotations on the doomed ones) and **`insert_processor_result(...)`** for WP-29b (`proposal`, or `accepted` when the current manifest's task has `autoAccept`; payload must be `sealed`; flushes, does not audit or commit).
- **`annotations/routes.py`** (`/v1/projects/{id}/annotations`): `POST` (create; retry → 200), `GET` (list in `(updatedAt, id)` pages with `targetId`, `patientId`, `seriesId`, `task`, `updatedSince` + tombstones), `GET /{id}`, `GET /{id}/revisions`, `POST /{id}/revisions` (`revision` = current + 1, else 409 `revision-conflict`; retry → 200), `POST /{id}/status` (`submitted` by the author from `draft`; `accepted`/`rejected` by `annotations.review` from `submitted|proposal|accepted|rejected`, with `revision` = current and an optional `reason`), `DELETE /{id}` (author, not accepted). `AnnotationOut` carries the envelope members (`id`, `task`, `type`, `target`, `provenance`, `status`, `revision`, `created`, `modified`; they validate against `annotation/envelope-v1`) plus `payload`, `assets`, `review`, the target's ancestry and the sync fields. Audit actions `annotation.create|revise|submit|accept|reject|delete` (the reason goes into the event).
- **`annotations/progress.py`:** `GET …/annotations/progress` (`data.read`; per task of the current manifest: `targets`, `completed` = targets with ≥ `readers` submitted/accepted annotations, `byStatus`, `mine`; site-scoped) and `GET …/annotations/next?after=` (`annotations.write`; `{item: {target, patientId, studyId, seriesId, assetId, tasks, after} | null}`). The functions `progress(db, project, site, user_id)` and `next_item(...)` are reusable (WP-32's console can call `progress(db, project, None, None)`).
- **`annotations/tasks.py`:** published manifests parsed once (process-local LRU), `tasks_of`, `LEVEL_TARGETS`, `IDENTITY` (`type`, `level`, `modality`, `regionOf`), `parse_ref`.
- **Derived assets** (`data/assets.py`, `data/models.py`): `assets.role` (`source | derived`, default `source`, check constraint). Slots take `role`; source needs `data.upload`, derived `annotations.write` (a mixed batch needs both). Completion and deletion check the permission of the asset's role (`ProjectAccess.demand`, new in `projects/authz.py`). Derived assets are left out of `assetCount`, `totalBytes` and `GET …/assets` (also with `updatedSince`); `GET …/assets/{id}` and downloads serve them. `AssetOut.role` is new.
- **Series checks** (`data/routes.py`): `modality` must be an entry of the current manifest (422 `unknown-modality`) and `plugin` that entry's (422 `plugin-mismatch`). Deleting a patient, study, series or source asset tombstones the annotations under it.
- **`manifests.orphan_problems`:** refuses a version that removes a task with live annotations (pointer `/manifest/tasks`) or changes its `type`, `level`, `modality` or `regionOf` (pointer at the member), code `orphan`.
- **`data/models.py`:** `ScopedRow` (id, project, site, `deleted_at`, timestamps) now under `EncryptedRow`; `scoped`, `visible`, `get_visible`, `existing` and `page` take any `ScopedRow`; `encode_cursor`/`decode_cursor` are public.
- **Docs:** spec §4 (annotation and asset plaintext fields), architecture §7 (annotation decisions, `demand`), §8 (derived assets built), §3 (rule 6 split), specs/README.md (rule 6 scope and the `orphan` code; changelog), WP-16b inputs.
- **Tests:** `apps/api/tests/test_annotations.py` (13): records and envelope validity, target/task checks (unknown and mismatched tasks, modality, region targets, stale epoch, key mode), revision immutability (API and trigger), the transition and permission matrix, per-reader uniqueness, site scoping (reads, writes, reviews, progress), deletion cascades, processor results (proposal, auto-accept, sealed keys, derived-from edits), derived assets (role, permissions, counts, listing, references), series entry checks, progress counts, queue order and readers, orphan blocking. `test_data.py`'s `data` fixture now publishes the seed manifest (series need one).

**Verification:** `make check` green (pytest 659; Vitest web 101 and every package suite). `make gen` regenerated `apps/api/openapi.json` and `apps/web/src/api/schema.d.ts`. Migration `0006` upgrades, downgrades to `0005` and upgrades again; `alembic check` clean. `make seed` twice on a fresh database (`ygg_seedcheck_wp25`, then dropped): first run created everything, second reported "data already present". `make e2e`: 36 passed, 1 failed (`upload.spec.ts`: the 4-byte pattern `MRN-` occurred by chance in the random ciphertext of a multipart part); rerun of `upload.spec.ts` alone: passed.

**Deviations and decisions**

- **Orphan checks for options and levels are the clients'.** The WP asked the server to block removing options and levels in use, but those IDs live only in encrypted bodies (spec §4, §6); storing them in plaintext would leak answers. The server checks tasks (removal and redefinition); WP-16b's client check now covers options, levels and labels.
- **Status lives on the annotation, not in revisions.** Reviews change the status without a new revision, so reviewers never re-encrypt bodies; each revision still records the status it was written with, and the audit chain records every transition.
- **Only authors revise and delete.** An edited proposal becomes the editor's own annotation with `derivedFrom` (envelope contract); admins reject rather than delete. Accepted annotations are final for their author; reviewers may overturn a verdict.
- **Referenced assets are listed in plaintext** (`assets` on each revision) so the server can check that they are derived, complete and filed under the target's series; spec §4 lists them. Patient- and study-level annotations cannot reference assets.
- **The task must still exist alike in the current manifest** (else 422 `unknown-task`), so a client on an older manifest cannot write a task a newer version removed.
- **`readers` is not enforced on create**; only the queue respects it (a target with `readers` user annotations leaves others' queues).
- **The queue skips show-if tasks and region-level tasks**: the server cannot evaluate conditions on encrypted answers, and regions annotate what a reader draws.

**Follow-ups**

- **WP-26:** create with a client UUIDv7, encrypting the payload as `annotation-payload` with `objectId` = annotation ID and `revision` = the revision number; every save is a new revision, so debounce server autosaves (drafts live in encrypted IndexedDB first). Submit with `POST …/status`. Apply show-if client-side to the queue's `tasks` and to progress. `AnnotationIn.status` and `ProvenanceIn.method` are required in the generated TS types (openapi-typescript makes defaulted members required).
- **WP-28:** labelmaps: slots with `role: "derived"` and the target series as `seriesId`, complete, then list the IDs in the annotation's `assets`.
- **WP-29b:** call `insert_processor_result` under the project lock, audit (actor: the processor's account or `None`) and commit; the author is the manifest processor ID. A second result of the same processor for the same task and target is 409 `annotation-exists` today: decide whether a new job appends a revision instead. Processors' derived assets need their own slot path.
- **WP-16b:** show server `orphan` problems on their field; count option, level and label uses client-side.
- **WP-32:** usage can count `annotations` by status; purges must delete revisions (updates are refused by the trigger) with their annotations.
- **Later:** optional Ed25519 signatures of annotations (spec §6); consensus (Phase 2); the queue runs one query per required task, fine for MVP sizes.

**Gotchas**

- `progress.router` is registered before `annotations.router`: `/annotations/{annotation_id}` would otherwise take `/annotations/next`.
- Series creation needs a published manifest naming the entry; tests and scripts that create series must publish one first.
- **Flaky E2E (pre-existing):** `upload.spec.ts` checks that no request body contains `MRN-` and other short markers, but uploads carry tens of MiB of random ciphertext, where a 4-byte pattern turns up about once in 4 GiB per position, so the check fails now and then. Limit the body check to plaintext requests (JSON) or longer markers.
- `Provenance` leaves out absent members (`exclude_if`) so it matches the envelope schema, which forbids nulls there.
