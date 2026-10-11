# WP-94 · Thumbnails and label example images

- **Status:** todo
- **Phase:** 2 (item 18, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 18 and the owner's decisions there first)

## Goal

Worklists show thumbnails, and label guideline cards show example images.

## Scope

- Thumbnails generated in the browser at ingest as an encrypted asset role; shown in the worklist.
- Example images for label guidelines, stored encrypted per project (resolve architecture §15 deviation 8 and record the decision).

## Acceptance

- E2E: thumbnails appear after upload; a guideline card shows its example.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
