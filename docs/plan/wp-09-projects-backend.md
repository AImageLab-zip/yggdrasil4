# WP-09 · Projects, manifests, authorization, audit

- **Status:** todo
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

_To be written by the session that executes this WP._
