# WP-107 · Follow-ups: security, storage, export, keys and console

- **Status:** todo
- **Phase:** 2, unified (after-G2 list (later-phases.md): Security and the format; Storage and export; Processors; Keys and console, [later-phases.md](later-phases.md))
- **Depends on:** WP-106
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md), after-G2 list (later-phases.md): Security and the format; Storage and export; Processors; Keys and console, first)

## Goal

Close the remaining platform follow-ups Phase 1b left.

## Scope

- Every item of those "After G2" lists that is a feature or a bug: epoch-age refusal, signatures on processor-written inputs, processor names from the verified descriptor everywhere, atomic manifest-edit check, the crypto/testing lint rule, orphan sweep fixes, export edge cases, a worker liveness hint, privacy-notice settings for other institutions, platform-sent legal notices, PRF passkeys gaining a key slot, a key-change page for non-admins, console digests, and the rest; also the R2-I1 and R2-I2 notes of docs/security/g2-review-2.md.
- Mark each item done or dropped (with the reason) in later-phases.md.

## Out of scope

Deployment and CI items (deferred by the owner).

## Acceptance

- Each fixed item has a test; the list in later-phases.md is updated.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
