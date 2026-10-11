# WP-100 · Annotation signatures

- **Status:** todo
- **Phase:** 2 (item 15, [later-phases.md](later-phases.md))
- **Depends on:** WP-81
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 15 and the owner's decisions there first)

## Goal

Authors sign their annotations with Ed25519, and readers verify them.

## Scope

- Signature over the annotation's revision and context; verification in readers, review and export; spec change under the frozen-spec rules.

## Acceptance

- Vectors in both languages; E2E: a forged author is flagged.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
