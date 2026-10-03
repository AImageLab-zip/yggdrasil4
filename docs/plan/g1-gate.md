# G1 · Gate: specs v1 frozen, Phase 1 re-plan

- **Status:** todo
- **Phase:** gate between Phase 0 and Phase 1
- **Depends on:** WP-01, WP-02, WP-03, WP-11, WP-12 (ideally all of Phase 0)
- **Spec:** §4–§11, §18

## Goal

Freeze the public contracts at v1 and re-validate the Phase 1 plan against what Phase 0 actually produced. This is a **planning-only session**: no feature code. Small contract fixes go in their own PRs.

## Checklist

1. Re-read spec §4–§11 against `specs/` and `specs/ygg1/README.md`. Fix gaps, or record them as follow-ups on the right Phase 1 WP.
2. Confirm that both vector suites (TS and Python) and the fixture parity tests run in CI and pass.
3. Read the handoff notes of WP-00 to WP-12. Fold the decisions that emerged into `docs/architecture.md`.
4. Rewrite the Phase 1 WP files (WP-13 to WP-37) where needed: scope, dependencies, acceptance. Each must still fit one session; split any that do not and update the status table.
5. After merge, tag `specs-v1.0.0` (`git tag -s` is not required; a lightweight tag is fine) and push the tag. From then on, breaking contract changes need a v2 schema.
6. Ask the user whether to extract `specs/` into a public `yggdrasil-specs` repository. Never publish anything without explicit approval.

## Acceptance

- A merged PR with the updated plan and architecture files, and the `specs-v1.0.0` tag pushed.

## Handoff notes

_To be written by the session that executes this gate._
