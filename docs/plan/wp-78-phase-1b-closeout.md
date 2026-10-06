# WP-78 · Phase 1b close-out: docs, README and the G2 revision

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: close-out)
- **Depends on:** WP-38 to WP-77 (the export WPs 54b to 54g included)
- **Spec:** §18 (gate G2); `docs/security/`; `docs/architecture.md`

## Goal

Leave `main` in the state the owner sends to the external reviewers: everything green, the documentation current, and the G2 package pointing at a revision.

## Inputs from earlier WPs

- The handoff notes of WP-38 to WP-77 (54b to 54g included), especially open follow-ups and new limits.
- WP-50: the threat model, code map, test vectors and the internal review's resolutions after SEC-A and SEC-B; `specs-v1.1.0` tagged.
- WP-54: draft terms and privacy notice, pending the owner's review.

## Scope

- **Full verification:** `make check`, the full E2E suite as CI runs it (`CI=1 playwright test --retries 0`), `make smoke`, the crypto suites in both languages with `YGG_REQUIRE_INTEROP=1`, the authorization and a11y sweeps, the opt-in performance checks (compare with WP-37's numbers), and the export checks of WP-54d and WP-54e (the bounded-memory export, the purge at expiry, an institution-run worker).
- **Security package:** re-read `docs/security/` against the code at this revision (code-map paths, the threat model's changes section for Phase 1b, the YGG1 changes since `specs-v1.0.0`); every internal-review finding still has a resolution that holds.
- **Docs:** the docs site (user guides for autosave, region tasks, 2D labelmaps, processors' trust anchor, export and export workers, legal pages), `README.md` status (Phase 1b done, awaiting G2), `CLAUDE.md` commands, arch §16 honest limits as users are told them.
- **Follow-ups:** collect what Phase 1b left open into `later-phases.md` (or a short "after G2" list) so nothing lives only in handoff notes.
- **Plan:** set Phase 1b's status rows; say in the README that the next step is G2 (the owner's actions list).

## Out of scope

Sending the package and tagging the review revision (the owner's actions).

## Acceptance

- Every command above is run and its result recorded in the handoff notes (numbers for the performance checks).
- `docs/security/README.md` names how to tag and archive this revision, and the owner's action list in `docs/plan/README.md` is current.
- `make check` is green and the PR's checks pass.

## Handoff notes

*Written by the session that executes this WP.*
