# WP-54b · Export I: contracts, admin-only permission, export workers and export jobs

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (3b. Export)
- **Depends on:** WP-38, WP-39 (storage isolation, bound uploads), WP-48, WP-49 (processor trust: anchor, bound grants, signed outputs, verified grant scope); after WP-54
- **Spec:** §2 (role table: "Export datasets"), §4 (Processor, Export rows), §10, §14; `specs/processor/api-v1.md`; `specs/ygg1/README.md` (§4 small-object types, §6.1, §13); `docs/architecture.md` §7, §12, §18

## Goal

The server side of export up to a claimed lease: only project admins create exports, a project registers the export worker it trusts with the same signed record as a processor, the admin's client hands over the exact object set with per-export key grants, and an export worker claims the job, reads its inputs and keeps its lease alive. Nothing is packaged or downloadable yet (WP-54c, WP-54d).

## Inputs from earlier WPs

- **Owner's decision 7** (`docs/plan/README.md`) and `docs/architecture.md` §18: binding; read it whole before starting.
- **Permission today:** `apps/api/src/ygg_api/projects/authz.py` has `Permission.DATA_EXPORT` (admins, and viewers with the flag `can_export` through `FLAG_PERMISSIONS`), listed in `READS`. The flag lives in `projects/models.py` (`Membership.can_export`, migration `0003`), `projects/routes.py` (`can_export`), `instance/usage.py`, the Members UI (`apps/web/src/pages/Members.tsx`, `projects/members.ts`, message `members.flag.canExport`), `scripts/seed.ts` and tests (`test_authz.py` maps the spec's role table, `test_authz_sweep.py` has a `viewer+export` caller, `test_members.py`).
- **Processors** (WP-29, WP-29b; `apps/api/src/ygg_api/processors/`): `registration.py` (signed `processor` record, tokens as SHA-256, rotation, revocation, signed removal), `api.py` (bearer-token routes, `lease_objects()`, `writable()`, `leased()`), `job_routes.py` (jobs, grants checked against `inputs.collect`, `stale-grant`, audit `job.grant` once per job), `expiry.py` (`processors.expire_leases`). WP-46 to WP-49 add the bound grant purpose (the root in `info`), the processor's trust anchor and signatures on processor-written objects: read their handoff notes, and reuse what they built rather than the WP-29 shapes.
- **Upload integrity** (WP-39): `storage.presign_put(key, size, sha256)`, `presign_upload_part(key, upload_id, n, size)`, `put_headers()`; completion reads multipart objects back, which exports must not do (§18).

## Scope

- **Permission:** `data.export` belongs to the admin role only. Remove the `can_export` flag (the `Flag` member, `FLAG_PERMISSIONS` entry, the membership column in a migration, the members API field, the Members switch and its message, the seed and tests). Change spec §2's "Export datasets" row to "No" for viewers and remove the interim note under the table (the planning PR left the row as the code still behaves, because `test_authz.py` checks the table against `permissions_of`); update `test_authz.py`'s `CELLS` (drop "If allowed") and its viewer-flag tests in the same commit. Exports are allowed in `active`, `read-only` and `archived` projects and refused in `shell`, `keyed` and `suspended` (adjust `READS` / `STATUS_ALLOWS` so registration of an export worker, which also needs `processors.manage`, works in the same statuses).
- **Contracts** (a minor release, entries in the `specs/README.md` changelog's Unreleased section, fixtures valid and invalid, `make gen`):
  - `specs/export/worker-descriptor-v1.schema.json`: closed; `kind: "export-worker"`, `id`, `version`, `name`, optional `description` and `homepage`, `formats` (the formats it writes), `destinations` (`host`, `worker`).
  - `specs/export/api-v1.md` and `specs/export/api/*-v1.schema.json`: the whole worker API of §18 (claim, the export payload, inputs pages, heartbeat with progress, parts, complete, fail, purge confirmation), problem types, lease fencing and the state machine `draft → queued → claimed → running → uploading → ready → expired | revoked`, with `failed` and `cancelled`. WP-54c implements the parts, complete and purge routes against it.
  - `specs/ygg1/README.md` §4: the small-object types `export-parameters` (subject the parameters' object ID) and `export-link` (subject the export ID), in the form WP-46 gave project-level types; both libraries learn the type names.
- **Export workers** (`processors/`): `processors.kind` and `processors.deployment` (migration; spec §4 already lists them). Member routes `POST|GET /v1/projects/{id}/export-workers` and `GET …/{wid}` reuse `registration.py`: the signed `processor` record with `entryId` `export`, an export-worker descriptor, `per-job` access only (`access-mismatch` otherwise), no manifest check; token rotation, revocation and signed removal work as for processors. `deployment` is `external` here (WP-54e adds `bundled`). A processor registration never accepts an export-worker descriptor and the reverse; processor jobs refuse export workers (`not-a-processor`) and exports refuse processors (`not-an-export-worker`).
- **Exports** (new package `ygg_api/exports/`, migration):
  - tables `exports` (the plaintext of spec §4's Export row; `parameters` as a `GrantedPayload`-like sealed object; `link_hash` and the sealed link may stay null until WP-54c), `export_inputs` (`(export_id, object_id)`, kind, annotation revision, grant epoch and grant bytes);
  - `POST /v1/projects/{id}/exports` (draft: worker, destination among the worker descriptor's, days 1–30, default 7, sealed parameters at the current epoch), `POST …/exports/{eid}/inputs` (≤ 10,000 per request; checks of §18: a live object of the project, the grant at the object's epoch (`stale-grant`), no duplicates, kinds; idempotent per object), `POST …/exports/{eid}:start` (every annotation's referenced derived assets present (`missing-derived-asset`), at least one input, `YGG_EXPORT_MAX_ACTIVE` unfinished exports per project (`too-many-exports`); fixes the input list), `POST …/exports/{eid}:cancel`, `GET …/exports` (newest first, paged) and `GET …/exports/{eid}` (detail with inputs paged), all `allowed(Permission.DATA_EXPORT)`.
  - a draft not started within `YGG_EXPORT_DRAFT_TTL_HOURS` (24) is deleted by a periodic task.
- **Worker routes** (`/v1/processors/{wid}/exports…`, the export worker's token): `exports:claim` (long poll like jobs, `FOR UPDATE SKIP LOCKED`, oldest first; a lease names the export, its parameters and the totals), `GET …/exports/{eid}/inputs?after=` (pages of ≤ 1,000 objects with entity metadata, the grant and fresh presigned GETs; lease-fenced), `…:heartbeat` (forward-only states, progress counters, answers `cancelled`), `…:fail` (sealed details, signed as WP-49 signs job failures). Lease expiry: extend `processors.expire_leases` (or a sibling task) so an expired export requeues and the third expiry fails it.
- **Audit:** `export.create`, `export.grant` (once per export, at start), `export.claim`, `export.cancel`, `export.fail`, plus `processor.*` for export workers with the kind visible in the detail.
- **Gates and docs:** every new operation in `test_authz_sweep.py` (`GATES`); arch §7, §12, §18 updated to what was built; spec §4 if a column differs.

## Out of scope

Archive parts, completion, links, downloads, expiry, purge and quotas (WP-54c). The worker program (WP-54d). The bundled worker (WP-54e). Any UI beyond removing the Members switch (WP-54f).

## Design notes

- Export workers reuse the `processor` record unchanged: the kind is bound by the descriptor hash (both descriptor schemas are closed), so YGG1 needs no new record type. Do not add a manifest section for exports.
- The server never derives an export's inputs: the admin's browser is the only source of the selection (labels live in encrypted bodies). The server's checks keep the set inside the project and consistent; the browser's verified index (WP-47, WP-49) keeps it honest.

## Acceptance

- `apps/api/tests/test_exports.py` (real services), every worker-API request and response validated against `specs/export/api/`:
  - an annotator, a viewer (with or without the old flag in the database before the migration) and a site-scoped member get 403 on every export route and see no export in any listing; a non-member gets 404; an admin succeeds;
  - an export worker registers with an export-worker descriptor and a signed record; a processor descriptor on that route, an export-worker descriptor on the processor route, and `full-project` access are refused;
  - a draft with inputs from another project, an unknown or tombstoned object, a grant at the wrong epoch, a duplicate, or an annotation without its labelmap asset is refused with the named problem; a started export accepts no more inputs;
  - the worker claims, pages through every input (grants open with the worker's key and the bound purpose; presigned GETs serve Range), heartbeats forward only, sees `cancelled` after an admin cancels, and fails with sealed details; three lease expiries fail the export; two workers claiming at once: exactly one wins;
  - a draft older than the TTL is deleted;
  - the audit chain holds `export.create`, `export.grant` (once), `export.claim`, `export.cancel` and `export.fail`.
- `test_authz.py` matches the new spec §2 row; `test_authz_sweep.py` lists every new operation.
- The specs fixture suites pass in both languages; `make gen` has no drift; `make check` is green; the Members E2E passes without the export switch.

## Handoff notes

*Written by the session that executes this WP.*
