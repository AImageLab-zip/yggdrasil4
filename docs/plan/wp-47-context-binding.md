# WP-47 · Context binding of member-written data in the web app, API and seed

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-B)
- **Depends on:** WP-46
- **Spec:** §4, §6, §7; `specs/ygg1/README.md` v1.1 (§2, §4); `specs/data/entity-meta-v1`; `docs/architecture.md` §4, §5, §8
- **Findings:** M2 (member-written data) of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

Every member-written object is written and read under YGG1 v1.1: the operator can no longer forge a member's data with a sealed key, move a row to another parent, re-target an annotation, or roll back encrypted metadata without the client noticing.

## Inputs from earlier WPs

- **WP-46:** the v1.1 format and both libraries: the key-mode rule, small objects v2 with `context`, the per-row `entity-meta` revision counter. Read its handoff notes for the exact `context` of each type.
- **M2 evidence (still true until this WP):** `apps/web/src/crypto/service.ts:465-477` (`objectKey`) and `apps/web/src/crypto/data.ts` (`openRows`, `openPayloads`) accept `keyMode: "sealed"` for any kind; `apps/web/src/crypto/data.test.ts:62-109` opens a patient row sealed with only the epoch public key.
- Writers of member data: the upload orchestrator (`apps/web/src/upload/`, entity metadata of patients, studies, series, assets), the series-geometry and completion-flag `PATCH`es (WP-22, WP-31), the annotation session (`apps/web/src/annotate/session.ts`), manifest text (`wizard/text.ts`), project text, audit reasons, project secrets (`projects/deidSecret.ts`), and the seed (`scripts/`). Readers: the index sync (`syncIndex`, the index cache), the viewers, the task panel, the processor SDK's input metadata.

## Scope

- **Key modes:** the crypto worker refuses `sealed` for member kinds; the API refuses `sealed` on member write routes (defence in depth; `test_data.py`, `test_annotations.py`).
- **Writers** produce v2 small objects with the right `context` for every member-written type, and increment the `entity-meta` revision on every re-encryption.
- **API:** stores the `entity-meta` revision per row (migration, plaintext column listed in spec §4) and requires each write to carry the next value (409 otherwise).
- **Readers** check the context against the row's plaintext hierarchy (study → patient, series → study, asset → series; annotation → target and task). A mismatch makes the row unreadable with a clear error (it is excluded from the index and listed in a "could not verify" notice); it is never shown as data. The index cache remembers the highest revision seen per row; a lower one is rejected the same way.
- **SDK inputs:** the processor SDK reads its inputs' metadata as v2 and checks the bound parents against the lease's hierarchy.
- **Seed and fixtures:** `make seed`, the E2E seed and the API test helpers write v1.1 data; existing dev databases need `make seed` again (say so in the handoff and `CLAUDE.md` if a command changes).
- **Docs:** arch §4, §5 and §8 describe the binding and what the server can and cannot still do.

## Out of scope

Processor-written objects and grants (WP-48, WP-49). Threat-model wording (WP-50).

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- `apps/web/src/crypto/data.test.ts`: the existing test that seals a patient row with only `pk_e` is inverted (it must now fail to open as a member kind; before: opened as valid).
- New worker tests: a series whose row is moved to another patient fails its context check; an annotation re-targeted to another series or task fails; replaying an older `enc_meta` after a newer one was seen is rejected.
- API tests: a member write with key mode `sealed` is 422; a stale `entity-meta` revision is 409.
- SDK test: an input whose bound parent differs from the lease's hierarchy is refused.
- E2E: the golden path, `upload.spec.ts`, `viewer.spec.ts`, `labelmap.spec.ts` and `wizard*.spec.ts` pass on v1.1 data; a test that tampers with a row's parent through the database shows the "could not verify" notice instead of the row.
- `make check`, `make e2e`, `make seed` (twice, idempotent) are green; `make gen` has no drift.

## Handoff notes

*Written by the session that executes this WP.*
