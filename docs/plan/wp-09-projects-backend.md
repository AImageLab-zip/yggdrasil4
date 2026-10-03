# WP-09 · Projects, manifests, authorization, audit

- **Status:** done-with-followups
- **Phase:** 0 — Foundations
- **Depends on:** WP-01, WP-03, WP-05
- **Spec:** §2 (permissions), §4 (Project and Site rows), §11 (manifest versioning), §13 (statuses, quotas, audit); `docs/architecture.md` §4.5, §7

## Goal

Projects with lifecycle states, versioned and signed manifests validated against the contracts, a single authorization layer, and the hash-chained audit log.

## Scope

- **Projects:**
  - slug, title, public summary;
  - status `shell | keyed | active | read-only | archived | suspended`;
  - quotas (storage bytes, members, processors), current manifest version, current epoch (populated by WP-10);
  - encrypted fields (full protocol text, internal notes) stored as ciphertext columns.
- **Sites:** display name in plaintext, contact details encrypted. CRUD by project admins.
- **Manifests:**
  - a versions table holding the exact bytes, the admin's signature and the signer key ID;
  - validation with Python `jsonschema` against `specs/manifest/v1`, with errors returned as problem+json carrying schema paths;
  - server-side signature verification as defence in depth (clients verify too);
  - a hook for orphan checks, filled in by WP-25.
- **Endpoints:**
  - a superadmin creates a project shell (on-prem path; the request flow is WP-32);
  - list and read projects (by membership);
  - update public fields;
  - publish and list manifest versions;
  - sites.
- **Authorization:**
  - one dependency, `require(permission, project_id, site_id=None)`, used by every route;
  - roles are permission bundles taken from the §2 table, plus per-member flags;
  - status gates: read-only blocks writes, archived blocks everything except reads, suspended blocks everything.
  - Superadmins are not members and never receive key material.
- **Audit:**
  - `audit_events` (actor, action, object ID, time, optional encrypted reason, `prev_hash`, `hash`);
  - a per-project chain plus an instance chain, appended in the same transaction as the action, serialized by an advisory lock;
  - a verification function, plus list endpoints for members (project chain) and superadmins (instance chain).

## Out of scope

- Memberships beyond the creating admin, invitations and epochs (WP-10).
- Usage-metadata endpoints (WP-32).

## Design notes

- A minimal membership row for the creator may be introduced here so that authorization is testable. WP-10 extends it, keeping the migrations linear.
- The hash is SHA-256 over a canonical encoding of the event plus the previous hash. Document the encoding next to the code.

## Acceptance

- **Tests:**
  - state transitions;
  - a permission-matrix test generated from the §2 table;
  - manifest validation errors with schema paths;
  - signature mismatches rejected;
  - the audit chain verifies and detects tampering.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

**What exists** (`apps/api/src/ygg_api/`, migration `0003`)

- **`projects/models.py`:** `projects` (slug, title, summary, `status` + `resume_status`, quotas, `manifest_version`, `epoch` = 0 until WP-10, `creator_id`, `protocol` and `notes` as `EncryptedText` JSONB), `sites` (name unique per project, `contact` `EncryptedText`), `memberships` (PK `(project_id, user_id)`; `role` as free text; flags `can_upload`, `reviewer`, `can_run_processors`, `can_export`; `site_id`; `state` `invited | awaiting_key | active | removed`), `signed_log` (PK `(project_id, seq)`; type, exact record and signature bytes, signer), `manifest_versions` (PK `(project_id, version)`; exact UTF-8 `document`, `sha256`, `log_seq` → `signed_log`). A composite FK `(project_id, site_id) → sites(project_id, id)` keeps site scopes inside their project (reuse it for patients in WP-11).
- **`projects/authz.py`:** `Permission` (11, with docstrings), `Role` (`admin`, `annotator`, `viewer`), `Flag`, `ROLE_PERMISSIONS`, `FLAG_PERMISSIONS` (a flag adds only to the role §2 gives it), `READS` / `DATA_WRITES` / `ADMIN_WRITES`, `STATUS_ALLOWS`, `permissions_of(role, flags)`, `ProjectAccess` (`project`, `membership`, `permissions`, `site_scope`, `check_site()`), **`require(db, user, permission, project_id, site_id=None, *, lock=False)`** and the route form **`allowed(permission, lock=False)`**: `access: Annotated[ProjectAccess, allowed(Permission.X)]`. Only `active` memberships count. Non-member → 404 `not-found`; role → 403 `forbidden`; status → 409 `project-status`; site → 403 `site-scope`. `lock=True` takes the project row `FOR UPDATE`.
- **`projects/status.py`:** `TRANSITIONS`, `can_move`, `set_status(db, project, to, *, actor_id, instance)` (audits `project.<status>`; `instance=True` for superadmin actions). Suspension stores `resume_status`; only that status ends it.
- **`projects/log.py`:** `SignedRecord` (common/v1 shape), `decode()` (record must be the caller's and the project's), `log_state()`, `append()` (CAS on the head → 409 `log-conflict`; replay with `yggdrasil_processor.crypto.replay_log` → 422 `record-malformed | record-signature | record-rejected`). Routes `GET /v1/projects/{id}/log?after=` (members) and `POST /v1/projects/{id}/genesis` (creator only; keys must be the account's identity keys).
- **`projects/manifests.py`:** `parse()` (no duplicate members, no NaN), `schema_problems()` (jsonschema; `InvalidParam.schemaPath`), `rule_problems()` (README rules 1, 2, 4, 5 and encrypted-text epochs ≤ current), **`orphan_problems()` (the WP-25 hook; returns `[]`)**. Routes `GET/POST /v1/projects/{id}/manifests`, `GET …/manifests/{version}`. Errors: 422 `manifest-invalid` with `errors[]` (`pointer` rooted at `/manifest`, `code` = keyword or rule name).
- **`projects/routes.py`:** `POST /v1/admin/projects` (superadmin: shell + `adminEmail` as creator and active admin), `GET /v1/projects` (active memberships, keyset `after`), `GET/PATCH /v1/projects/{id}` (title, summary, `protocol`, `notes`; encrypted fields must use the current epoch, else 409 `stale-epoch`), sites CRUD under `/v1/projects/{id}/sites` (409 `site-name-taken`, `site-in-use`), `GET /v1/projects/{id}/audit`.
- **`audit.py`:** `AuditEvent` (`project_id` null = instance chain; no FK so the chain outlives its project), `append(db, action, *, actor_id, object_id, project_id, instance, reason)`, `event_hash`, `verify_chain(db, project_id) -> ChainCheck(events, broken_at)`, `list_chain`, `GET /v1/admin/audit`. The hash encoding is in the module docstring.
- **Elsewhere:** `contracts.py` (`validator(schema_id)` over `specs/**/*.schema.json`; the WP-01 loader question); `auth/sessions.Superadmin` dependency; `schema.UUID7`, `byte_length`, `EncryptedText`; `db.enum_column` / `db.one_of` (moved from `auth/models.py`); `ProblemError(errors=…)`; `InvalidParam.schemaPath`. The API now depends on `jsonschema` and the workspace's `yggdrasil-processor`.
- **Spec §4** lists the new plaintext columns (membership, signed log, manifest versions, audit chain fields, project epoch and creator). **Architecture** §3, §4.5 and §7 record the runtime schema loading, the server-side replay and the gates. **CLAUDE.md** gained the `allowed`/`audit.append` invariant.
- **Tests** (`apps/api/tests/`): `test_projects.py`, `test_authz.py` (permission matrix parsed from the spec §2 table for every role × flag combination, `require` gates, site scope, lifecycle), `test_manifests.py`, `test_signed_log.py`, `test_audit.py` (tampering with every hashed field, deletion and renumbering, 8 concurrent appends). Helpers: `tests/signing.py` (`Identity`, `Log.sign`), conftest fixtures `superadmin`, `new_project(genesis=True, **fields)` → `ProjectSetup`, `give_identity`.

**Verification:** `make check` green (pytest 555, Vitest 243 + 175 + 24 + 20). `make gen` regenerated `apps/api/openapi.json` and `apps/web/src/api/schema.d.ts`.

**Deviations and decisions**

- **Manifest versions are log records.** Following WP-03, publishing appends a signed `manifest` record; the signature lives in `signed_log`, and `manifest_versions` points to it, instead of a separate signature column. So WP-09 creates the signed log and the **genesis** endpoint (the admin set must exist before a manifest can be signed). WP-10 adds the other record types, epochs and wraps on the same `log.append`.
- **Publish order:** the record is appended first (409 when the head moved), then the manifest is validated; any refusal rolls everything back.
- **Shell creation** names the first admin (`adminEmail`); a superadmin cannot name themselves (422 `admin-is-superadmin`) so superadmins stay non-members. No email goes out yet.
- **Sites, public fields and encrypted texts** use `manifest.edit` ("edit the project's settings"). Slugs are immutable. Quotas change through WP-32.
- **Status gates:** `shell`, `keyed` and `read-only` refuse data writes but allow admin writes (removing a member must stay possible); `archived` allows reads only; `suspended` nothing.
- **Rule 3 (plugin IDs)** is not checked: it needs the plugin descriptors (WP-13). `regionOf` checks the target's geometry/segmentation kind only for built-in `ygg.*` types.
- **`schemaPath`** is jsonschema's evaluation path, which leaves out `$ref` steps.
- **Audit:** truncating the tail of a chain is undetectable from the chain alone; detecting it needs a head recorded elsewhere (WP-32's export).

**Follow-ups**

- **WP-10:** extend `memberships` (signed record reference) and use `log.append` for invitation, member-key, role-change, removal and epoch records under `require(..., lock=True)`; move `shell → keyed` and `keyed → active` with `status.set_status` after checking their preconditions; set `projects.epoch`. Decide whether `invited`/`awaiting_key` members may read project metadata (`require` admits only `active`). Email the first admin of a new shell.
- **WP-11:** `require(db, user, Permission.DATA_UPLOAD, project_id, site_id)` for site-scoped data; `access.site_scope` filters listings; quotas are on `projects`.
- **WP-13:** add rule 3 (plugin IDs) to `rule_problems` once descriptors exist.
- **WP-25:** implement `manifests.orphan_problems` with the annotation tables.
- **WP-32:** status actions through `status.set_status(..., instance=True)`; quotas; audit export (record the chain heads). `Superadmin` is the dependency.
- **WP-36:** ship `specs/` next to the API (`contracts.SPECS_DIR` is the repository's `specs/`).
- **Performance:** `log.append` replays the whole log on every append (signatures included). Fine for hundreds of records; cache the replayed state per head if logs grow.

**Gotchas**

- `audit.append` takes the chain's advisory lock until commit. Within one transaction, append to the project chain before the instance chain (as `append` does) to keep lock order.
- `IntegrityError` on flush is mapped to 409s (`slug-taken`, `site-name-taken`, `site-in-use`); the session is unusable after it, so raise right away.
- Superadmin tests: the `superadmin` fixture flips the session's method to `passkey` in the database rather than running a WebAuthn ceremony.
