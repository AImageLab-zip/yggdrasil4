# WP-25 · Annotation backend

- **Status:** todo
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

_To be written by the session that executes this WP._
