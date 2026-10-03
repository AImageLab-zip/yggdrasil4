# WP-25 · Annotation backend

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1; may run alongside WP-19 to WP-24)*
- **Depends on:** WP-09, WP-11
- **Spec:** §4 (Annotation row), §6 (envelope, lifecycle and versioning), §11 (blocked manifest changes), §12 (queue, progress)

## Goal

The annotation API: append-only, versioned records with encrypted payloads, the review workflow, progress counts and the "next item" queue.

## Scope

- **Records:**
  - plaintext envelope fields: client-generated UUIDv7 ID, target IDs, task, type, author (user or processor), status, revision, manifest version, timestamps;
  - the encrypted payload (body and selector) with its epoch and key mode;
  - dense data (labelmaps) referenced as assets.
- **Revisions:** every edit appends a new revision; old revisions are immutable.
- **Status transitions** with permissions:
  - annotators: draft → submitted;
  - reviewers (flag) and admins: accepted or rejected, with an encrypted reason;
  - processors: `proposal`, unless the task allows auto-accept.
- **Per-reader uniqueness:** one active annotation per task, target and reader.
- **Manifest edits:** task-level orphan checks, via the WP-09 hook.
- **Progress counts** per task and status, for the project UI and the superadmin console.
- **Next-item queue:** an endpoint returning the next target that lacks the caller's annotation for a required task, scoped by site.

## Out of scope

UI (WP-26 onward) and multi-reader consensus (Phase 2).

## Acceptance

- Tests cover the transition and permission matrix, revision immutability, queue ordering, the counts and orphan blocking.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

_To be written by the session that executes this WP._
