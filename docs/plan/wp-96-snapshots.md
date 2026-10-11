# WP-96 · Dataset snapshots

- **Status:** todo
- **Phase:** 2 (item 6, [later-phases.md](later-phases.md))
- **Depends on:** WP-81
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 6 and the owner's decisions there first)

## Goal

Admins freeze a dataset release with consensus applied, reproducible from revisions.

## Scope

- A snapshot names the manifest version, the items and the annotation revisions (and consensus) it includes; signed in the admin's browser.
- Export a snapshot; compare two snapshots.

## Out of scope

DOIs (Phase 3).

## Acceptance

- E2E: make a snapshot, change an annotation, export the snapshot: it holds the old revision.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
