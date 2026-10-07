# WP-54b · Export I: contracts, admin-only permission, export workers and export jobs

- **Status:** done-with-followups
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

**What exists**

- **Permission** (`projects/authz.py`): `Flag.CAN_EXPORT` and its `FLAG_PERMISSIONS` entry are gone; `data.export` is the admin role's alone. It left `READS` for its own class `EXPORTS`, which `STATUS_ALLOWS` grants in `active`, `read-only` and `archived` only. `memberships.can_export` is dropped (migration `0019`), with the members API field (`MemberFlags`; a client still sending `canExport` gets 422), the console's flags, the Members switch and `members.flag.canExport`, the seed's flag and the tests (`test_authz.py` `CELLS` without "If allowed", the status gates; `test_authz_sweep.py` without the `viewer+export` caller; `test_members.py`; `members.spec.ts` toggles "Can upload" and checks that no "Can export" switch exists). Spec §2's row says "No" for viewers and the interim note is gone.
- **Contracts** (`specs/export/`, Unreleased in the `specs/README.md` changelog): `worker-descriptor-v1` (closed; `kind: "export-worker"`, `id`, `version`, `name`, `description`, `homepage`, `formats` (LocalIds), `destinations` (`host`, `worker`)); `api-v1.md` (the whole worker API, problems, lifecycle, member endpoints); `api/` schemas `registration-request`, `lease`, `inputs-page`, `heartbeat-request`, `heartbeat-response`, `fail-request`, `export`, and for WP-54c `part-request`, `part-response`, `part-complete-request`, `complete-request` (the parts listed with size and SHA-256, and the sealed `location` for `worker`), `purges`; valid and invalid fixtures for each. `inputs-page` reuses the processor lease's `InputObject`; the claim reuses the processor `claim-request`; registration answers the processor `registration-response`. `specs/processor/api-v1.md` names `not-a-processor` and the shared context and log.
- **YGG1** (`specs/ygg1/README.md` §2.3, §4, §4.1, §9.1): small-object types `export-parameters` (object ID the `GrantedPayload`'s `id`) and `export-link` (the export ID), context-bound to the project like the project-level types, member-written with `derived` keys; an export's failure details and archive location are `job-log` objects bound to the export ID. `packages/crypto` (`bound.ts`, `small.ts`, `output.ts`) and `yggdrasil_processor.crypto` know them; `gen-v11-vectors.ts` adds them to `small-objects-v2.json` and `key-modes.json` (additions only).
- **Export workers** (`processors/models.py`, `exports/workers.py`): `processors.kind` (`processor | export-worker`) and `processors.deployment` (`bundled | external`), with a check that an export worker has entry `export` and `per-job`. `POST|GET /v1/projects/{id}/export-workers`, `GET …/{wid}`, `POST|DELETE …/{wid}/token` (`data.export` plus the role's `processors.manage`). Registration reuses `registration.py` (`check_descriptor_bytes`, `descriptor_problems(…, schema)`, `check_id_free`, `count_active(kind)`, `find(…, kind)`, `revoke`); `descriptorBytes` are required. The processor routes (`…/processors`, `{id}`, `/token`, `/wrap`) now see only `kind = processor`; each kind has its own count against `quota_processors`. `revoke()` (also through the signed removal) cancels an export worker's open exports (`export.cancel` each). Console usage: `AdminProcessor.kind` and `.deployment`; the active-processor count counts processors only.
- **Exports** (`exports/models.py`, `exports/routes.py`, migration `0019`): tables `exports` and `export_inputs` (see arch §18 "As built"). Member routes under `/v1/projects/{id}/exports`: create (draft), `/{eid}/inputs` (≤ 10,000; `unknown-object`, `stale-grant`, `stale-revision`, `invalid-revision`, `duplicate-input`; idempotent), `:start` (`no-inputs`, `missing-derived-asset`, `too-many-exports`, `processor-revoked`), `:cancel` (`export-final`), list (newest first, `status`, `after`, `limit`) and detail (parameters, error, inputs paged by object ID with `kind`, `after`, `limit`). Settings `YGG_EXPORT_MAX_ACTIVE` (2) and `YGG_EXPORT_DRAFT_TTL_HOURS` (24).
- **Worker routes** (`exports/api.py`, tag `processor`): `POST /v1/processors/{id}/exports:claim`, `GET …/exports/{eid}/inputs?lease=&after=&kind=&limit=`, `POST …/exports/{eid}:heartbeat` (status forward only, progress ≤ totals), `POST …/exports/{eid}:fail` (`SignedJobError`). `processors.api.input_objects` builds the input objects for jobs and exports alike (`GivenInput` protocol). `exports/expiry.py`: `expire_leases` (called from `processors.expire_leases`; requeue, third expiry `failed` with `export.fail`) and `delete_stale_drafts` (task `exports.delete_stale_drafts`, every 15 minutes, `export.cancel` with no actor), registered in `jobs.TASK_MODULES`.
- **Audit:** `export.create`, `export.operator-visible` (when the worker is `bundled`; nothing creates one before WP-54e), `export.grant` (once, at start), `export.claim`, `export.cancel`, `export.fail`; `processor.register|token|revoke|remove` for export workers.
- **Tests:** `apps/api/tests/test_exports.py` (12 tests, real services, every worker request and response validated against `specs/export/api/`); `test_authz_sweep.py` lists the 15 new operations.

**Verification** (this session)

- `make check`: green (pytest 1162 passed, 6 skipped, `test_exports.py` 12 and the sweep with the 15 new operations included; specs 356 and `uv run pytest specs` 404, both with the new fixtures; crypto 338; SDK 424 passed, 1 skipped; web 372 with the messages check; landing build and link check).
- `make e2e` on a fresh `ygg_e2e`: 107 passed, 2 skipped (opt-in), `members.spec.ts` included (no "Can export" switch; the flags dialog toggles "Can upload").
- `make gen`: no drift after the final commit (OpenAPI, `schema.d.ts`, the specs' generated code, the YGG1 vectors (additions only), the en catalog without `members.flag.canExport`).
- `alembic check` after `upgrade head`; `downgrade 0018` and `upgrade head` again by hand and in `test_the_old_viewer_flag_does_not_survive_the_migration` (a viewer flagged `can_export` before `0019` gets 403 on every export route after it).
- Not run: `make smoke` (no deployment change).

**Deviations and decisions**

- **Export-worker routes need `data.export` plus the role's `processors.manage`** (checked on the role only, not the status), so registration, rotation and revocation work in `archived` projects as exports do. The signed removal stays `POST …/removals` (`members.manage`), so it is not available in an `archived` project; revocation is.
- **Export workers count separately against `quota_processors`** (no new quota): "their own count" without a new setting.
- **Registration request** (`specs/export/api/registration-request-v1`): no `processor` entry and no `access` (the record states both: entry `export`, `per-job`; a `full-project` record is `access-mismatch`), and `descriptorBytes` required (a new contract has no legacy registrations).
- **Annotation inputs name their revision**, which must be the current one (`stale-revision`): the admin's client verified that revision's payload when it filtered labels.
- **Inputs are checked when added; the start checks only derived assets, the count and the worker.** Objects deleted after they were added are left out of the worker's pages; the totals stay as fixed at the start.
- **Draft deletion is audited as `export.cancel` with no actor** and lease requeues are not audited (every claim is): arch §18's action list has no `export.requeue` or draft action.
- **Failure details reuse `job-log`** bound to the project and the export ID (and so does the worker-destination location in WP-54c's contract): no new output type, the WP-49 signature covers it unchanged.
- **Contract details settled for WP-54c** (adjust there if needed, as an Unreleased change): parts are numbered `part` (archive part) and `chunk` (multipart part), `parts/{part}:complete` and `:abort`, `complete` lists every part with size and SHA-256, purges are `GET …/exports/purges` and `POST …/exports/{eid}:purged`.
- **Not implemented:** project texts (protocol, encrypted manifest text) as export inputs; WP-54g adds them (a new input kind is an additive change).

**Follow-ups**

- WP-54c: the parts, complete, abort and purge routes against the contract; links (`link_hash`, `link`), downloads, expiry, revocation, quotas, the sweep, and the cleanup of stored parts on cancel, fail and lease loss.
- WP-54e: `deployment = bundled` registrations (`operator_visible`, `export.operator-visible` are already wired at creation).
- WP-54f: the Export page and lists (`schema.d.ts` has the routes); the processors UI never shows export workers (its list filters them out server-side).
- WP-54g: project texts as inputs.

**Gotchas**

- The export-worker routes live in `exports/workers.py` but their operation IDs are `exports_*`; the worker routes' tag is `processor` (`processor_claim_export`, …), like the processor API's.
- `test_exports.py::test_the_old_viewer_flag_does_not_survive_the_migration` downgrades the test database to `0018` and upgrades it back; it drops any export rows other tests left.
- `exports.models.FINAL` is what an admin can no longer cancel (`ready` included); `UNFINISHED` is what `YGG_EXPORT_MAX_ACTIVE` counts (`queued` and leased, not drafts).
