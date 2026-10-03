# WP-15 · Wizard I: basics, members, publish

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-13, WP-14b
- **Spec:** §7 (anonymization declaration), §8 (unrecoverable data if all admins lose access), §11 (steps 2, 7, 9; templates); `docs/architecture.md` §3, §4.5

## Goal

A project admin turns a project shell into an active project with a signed first manifest.

## Inputs from earlier WPs

- A shell is created by a superadmin (`POST /v1/admin/projects`) or `ygg-admin create-project`; its `adminEmail` becomes the creator and only admin. The creator must post the **genesis** record (`POST …/genesis`) before any other record (WP-09).
- Keying is `POST …/epochs` with epoch 1 (no chain entry), which moves `shell → keyed`. The project becomes `active` once two admins of the log hold a wrap (WP-10). Invitations work while the project is a shell.
- Publishing is `POST …/manifests` with a signed `manifest` record over the exact UTF-8 bytes; errors come back as 422 `manifest-invalid` with JSON pointers rooted at `/manifest` (WP-09).
- Project fields: `PATCH /v1/projects/{id}` (title, summary, `protocol` and `notes` as `EncryptedText` at the current epoch); sites CRUD under `…/sites`. Retention and ethics reference live in manifest `settings` (WP-01).
- Templates: `specs/templates/*.json` (WP-01).

## Scope

- **Wizard frame:**
  - step navigation; placeholders for the structure, modalities and tasks steps (WP-16), processors (WP-31) and guides (WP-34);
  - a manifest draft with per-step validation: Ajv against `specs`, plus the manifest rules 1, 2, 4 and 5 of `specs/README.md` in TypeScript (shared with WP-16);
  - the draft persisted in IndexedDB, encrypted under an identity-derived key (there is no epoch key before keying), and resumable.
- **Basics:** title, summary, protocol and notes, sites, retention period, ethics approval reference.
- **Declarations:** the anonymization declaration (spec §7) and the acknowledgement that data is unrecoverable if every admin loses access (spec §8). Both are required before keying and are recorded as audit events through a small new endpoint (audit action `project.declare`, appended with `audit.append` in the same transaction).
- **Keying:** genesis (if missing) and epoch 1 generated in the worker.
- **Members:** reuse the WP-14b invite flow. The step requires at least two admins and says plainly why.
- **Review and publish:** a summary plus the manifest JSON; the manifest is signed in the worker and published; the page shows when the project becomes active.
- **Templates:** import a manifest JSON (validated) and export the current one as a reusable template. The starter templates from `specs/templates` are offered.

## Out of scope

The structure, modalities and tasks steps (WP-16), and edits after publishing (WP-16b).

## Acceptance

- E2E: shell → basics and declarations → keyed → second admin admitted → publish v1 → project active, with the declaration events in the audit tab.
- An imported template validates and round-trips byte-for-byte through export.
- The TS manifest rules agree with the server: move the cases of `test_rules_beyond_json_schema` (`apps/api/tests/test_manifests.py`) into shared fixtures under `specs/`, each naming its expected rule, and run them in pytest and Vitest with identical results.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
