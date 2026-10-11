# WP-85 · Photo editing: crop, mirror, rotate

- **Status:** todo
- **Phase:** 2 (item 20, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 20 and the owner's decisions there first)

## Goal

Readers crop, mirror and rotate photos as a stored transform; shapes follow and the encrypted original is untouched (P7).

## Scope

- A per-image display transform (crop rectangle, flips, 90° and free rotation) stored as an encrypted small object, versioned like annotations.
- Viewer and every annotation tool apply it; existing shapes and masks stay in original image coordinates and follow the transform.
- Export carries the transform and, optionally, transformed copies.

## Out of scope

Pixel editing of originals.

## Acceptance

- E2E: rotate and crop a photo, draw a polygon, reload: the polygon sits on the same anatomy; export coordinates are in original space.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
