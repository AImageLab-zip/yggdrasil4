# WP-99 · Trusted-device approval

- **Status:** todo
- **Phase:** 2 (item 14, [later-phases.md](later-phases.md))
- **Depends on:** WP-80
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 14 and the owner's decisions there first)

## Goal

A signed-in device approves a new device by QR code, re-wrapping the keys without a recovery code (recovery option C).

## Scope

- QR flow between devices; safety confirmation; recorded as a bundle update (YGG1 §11.5).

## Acceptance

- E2E with two browser contexts.
- Guides for new or changed pages; FormatJS messages (en and it); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
