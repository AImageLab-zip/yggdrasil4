# WP-106 · Follow-ups: annotation, viewer and ingest

- **Status:** todo
- **Phase:** 2, unified (after-G2 list (later-phases.md): Annotation; Viewer, formats and ingest, [later-phases.md](later-phases.md))
- **Depends on:** WP-103
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md), after-G2 list (later-phases.md): Annotation; Viewer, formats and ingest, first)

## Goal

Close the feature gaps Phase 1b left in annotation, the viewer and ingest.

## Scope

- Every item of the "Annotation" and "Viewer, formats and ingest" lists of "After G2" in later-phases.md that is a feature or a bug (not a test-environment note): offline answering of unopened items, region-task gaps, per-frame masks on multi-frame images, shape editing gaps, proposals navigation, merging series across studies, NIfTI/NRRD header review, de-identification edge cases, plugin-declared wizard previews, and the rest.
- Mark each item done or dropped (with the reason) in later-phases.md.

## Out of scope

Safari and physical-tablet testing (owner's devices).

## Acceptance

- Each fixed item has a test; the list in later-phases.md is updated.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
