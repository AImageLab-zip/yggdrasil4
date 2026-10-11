# WP-105 · DOIs for dataset snapshots

- **Status:** todo
- **Phase:** 2, unified (Phase 3 list: Zenodo DOIs, [later-phases.md](later-phases.md))
- **Depends on:** WP-96
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md), Phase 3 list: Zenodo DOIs, first)

## Goal

An admin can publish a snapshot's dataset card (and, if they choose, an export) to Zenodo and get a DOI.

## Scope

- Zenodo deposit through its API with the admin's token, from the export worker; the DOI stored on the snapshot; Zenodo sandbox in tests.

## Out of scope

Other repositories.

## Acceptance

- Test against the Zenodo sandbox (opt-in, like the TotalSegmentator E2E).
- Guides for new or changed pages; FormatJS messages (en and it); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
