# WP-47 · Context binding of member-written data in the web app, API and seed

- **Status:** done-with-followups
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

**What exists**

- **Worker** (`apps/web/src/crypto/`):
  - `sealSmall(projectId, { context, objectId, revision }, plaintext)` and `openSmall(projectId, epoch, object, sealed, { minRevision })` seal and open only YGG1 1.1 version 2 (`sealBoundObject` / `openBoundObject`); `ProjectObject.context` is a `BoundContext` without `projectId`, which the worker fills in, so the page cannot bind to another project. Every caller (entity metadata, payloads, manifest text, project text, project secrets, audit reasons) passes its context.
  - `openRows(projectId, kind, rows)` (`data.ts`): rows carry `parentId` (the plaintext column) and `encMeta.revision`, optionally `minRevision`; `checkKeyMode(kind, "member", keyMode)` refuses `sealed` (`rejected`), a row bound to another parent or kind is `authentication-failed`, an older revision `rejected`, version 1 `malformed`. Results carry the verified `revision`.
  - `openAnnotations(projectId, items)`: items carry `target`, `task` and `writer` (from `provenance.actor.kind`, `writerOf` in `annotate/api.ts`); members' payloads must be version 2 with `derived` keys; processors' (`sealed`) are opened as version 2 when they are, else as version 1 (until WP-49).
- **Index** (`data/projectIndex.ts`, `data/sync.ts`): entries carry `revision`; `ProjectIndex.minRevision(id)` is the highest verified per row, kept in the snapshot (version 2, so older caches are dropped and rebuilt) and while a row is unreadable; `syncIndex` passes the parent from each row's column and the minimum. Unreadable rows stay out of the tree; the worklist notice now reads "… could not be decrypted or verified and is not listed" (`workspace.worklist.unreadable`, `data-guide="worklist-unreadable"`).
- **Writers:** `upload/sealing.ts` `sealMeta(projectId, id, meta, parentId, revision = 0)`; `upload/run.ts` `rewriteMeta` for the patient form edit and the series geometry `PATCH` (revision stored + 1; after `stale-revision` it reads the row and seals on top: last writer wins). `annotate/api.ts` `sealPayload` binds target and task (`reviseAnnotation` now takes `target`); `wizard/text.ts`, `wizard/BasicsStep.tsx`, `projects/deidSecret.ts`, `projects/data.ts` bind their type.
- **API:** migration `0016` adds `meta_revision` (BigInteger, 0..2³²−1, plaintext; spec §4 lists it) to patients, studies, series and assets. `EncMeta.revision` is required on writes and returned on reads. `EncMeta.store` (`data/rows.py`) refuses `sealed` (422 `invalid-key-mode`, pointer `…/encMeta/keyMode`), requires 0 on create and stored + 1 on rewrite (409 `stale-revision`, pointer `…/encMeta/revision`), and treats the same revision with the same bytes as a no-op.
- **Contracts:** `processor/api/lease-v1` adds optional `metaRevision` to entity and asset objects (fixtures: `valid/per-job.json`, `invalid/negative-meta-revision.json`; changelog entry in `specs/README.md`; `processor/api-v1.md` §4 says what a processor must check). The API's lease sends it (`processors/api.py`).
- **SDK** (`yggdrasil_processor.runner`): `open_meta` opens inputs' metadata as version 2 bound to the lease's `parent` and `metaRevision`; `open_payload` opens members' payloads (provenance `user`) as version 2 bound to the envelope's target and task, processors' as version 1 unless they are version 2; a study or series whose lease parent is an input of the wrong kind is refused. Failures are `TrustError`s, which fail the job.
- **Seed and fixtures:** `scripts/seed.ts` writes version 2 metadata, texts and the secret; on a database seeded before WP-47 it tombstones the version 1 patients (with everything below them) and seeds again, and replaces a version 1 protocol, notes and `deid-uid` secret, so `make seed` once is enough. `scripts/processor.ts` reads series metadata as version 2. `apps/web/e2e/fresh.ts` writes version 2 (and exports `openRowMeta` for specs); `propose` now uploads the proposal's asset under a derived key (members never write `sealed`). API test helpers (`test_data.meta(epoch, revision)`, `test_processor_sdk.Member.meta(…, parent)`, the sweep bodies) carry revisions.
- **Docs:** arch §4.4 (what each type binds, key modes, and what the server can still do), §4.7, §4.8, §5 (revisions, binding, index cache), §8 (asset metadata bound to its series); spec §4; CLAUDE.md (invariant, `make seed`).

**Regression tests first (run on the unfixed code)**

- `apps/web/src/crypto/data.test.ts` "refuses a member-written row sealed with only the epoch public key (M2)": inverts the old "opens derived and sealed metadata" case, which on `main` asserted that a patient row sealed with only `pk_e` opened as `{ id, meta }`. With the old `data.ts`/`service.ts` restored, all seven new or changed cases of the file failed (7 failed, 8 passed): the old worker opened only version 1 and took no parent, target, task or minimum revision, so nothing of a move, re-target or replay was checked.
- `apps/api/tests/test_data.py` `test_members_never_write_sealed_metadata` / `test_metadata_revisions`: on the old API a sealed patient was created (201; the old `test_sealed_rows_carry_their_key` asserted it) and there was no revision; with the old source the new tests fail (`revision` is an unknown field, 422 `validation`).
- `sdk/python-processor/tests/test_runner.py` `test_inputs_bound_to_another_parent_are_refused[series|asset]`: the old runner never compared parents (the old fake lease gave the series a random `parent` and the job ran); with the old `runner.py` both cases fail (it opened only version 1).

**Verification** (this session)

- `make check`: green (pytest 1053 passed, 6 skipped; web 322, crypto 321, specs 315 and the other suites).
- `pnpm --filter @yggdrasil/web exec vitest run src/crypto/data.test.ts`: 15 passed (the inverted M2 case, moved series/asset/kind, replay through the index and its cache, re-targeted target/kind/task/version, a member's payload with a sealed key).
- `uv run pytest apps/api/tests/test_data.py`: 20 passed (sealed metadata 422 on patients, studies, series and assets; revisions 409; retry no-op). `test_authz_sweep.py`: 9 passed. `test_processor_sdk.py` (the SDK against the real API with version 2 inputs): passed within `make check`.
- `uv run pytest sdk/python-processor/tests`: 392 passed, 1 skipped (with the two moved-parent cases).
- `make seed` on the dev database seeded before WP-47: it deleted the version 1 data and seeded again; a second run: "data already present" (idempotent).
- `make e2e` (fresh `ygg_e2e`): 66 passed, 2 skipped (opt-in), 1 failed: `requests.spec.ts` "a superadmin suspends…" with `fetch failed … other side closed`, which passed on a rerun of that file (5 passed): the known flake WP-53 covers. Among the passes: the golden path, `upload.spec.ts`, `viewer.spec.ts`, `labelmap.spec.ts`, `wizard*.spec.ts`, `ingest.spec.ts`, `processors.spec.ts` (the SDK reading version 2 inputs the web app uploaded), and the new `binding.spec.ts` (a series moved to another study in the database is not listed; the worklist shows "1 record could not be decrypted or verified and is not listed."). An earlier run on the old, persistent `ygg_e2e` also failed `projects.spec.ts` (two `secret.update` events: the seed replaced the version 1 secret) and timed out the console a11y test on its large audit chain; both passed on the fresh database.
- `make gen`: no drift.

**Deviations**

- The worker also refuses a `sealed` payload whose provenance names a user (`writer`), beyond the WP's list; it is the annotation half of M2.
- Rewrites after `stale-revision` re-read the row and seal on top (last writer wins, as arch §5 already said) instead of failing the upload.
- `FreshProject.propose` (E2E) uploads the proposal's derived asset under a derived key: the member asset route now refuses `sealed`, and processor outputs through the processor API keep `sealed` with empty metadata.

**Follow-ups**

- WP-49: processors write version 2 payloads and job logs; then drop the version 1 branch in `openPayloads` (`crypto/data.ts`), `Job.open_payload` (SDK), `fresh.ts` `annotations()`, and make `openSmallObject` / `open_small_object` refuse the context-bound types (WP-46 follow-up).
- The SDK does not check key modes of its inputs (a lease could hand it `sealed` member metadata); WP-48 or WP-49, with the trust anchor, should add `check_key_mode` there.
- Existing dev databases: run `make seed` once (it replaces pre-WP-47 data); other projects' version 1 data shows as "could not be decrypted or verified". The play worktree (`ygg_play`) was not touched and needs the same.

**Gotchas**

- A row's parent comes from its plaintext column: patients none, studies `patientId`, series `studyId`, assets `seriesId` (`parentOf` in `data/sync.ts`). `BoundContext` for a patient needs `parentId: null` explicitly.
- `EncMeta.revision` is required in API bodies (no default), so every client must send it; asset metadata is always revision 0.
- The index's `holds()` skips rows re-listed with the same `updatedAt`, so a row tampered with in the database without touching `updated_at` is noticed only by a fresh index (another device, or after the cache is dropped). The E2E test sets `updated_at`.
- CI's per-Python SDK job (`uv run --isolated --with ./sdk/python-processor`) ran a stale cached wheel on the self-hosted runners (persistent `~/.cache/uv`; uv keyed local builds on `pyproject.toml` only): 13 runner tests failed with "unsupported small-object version 2". `sdk/python-processor/pyproject.toml` now sets `[tool.uv] cache-keys` to include `src/**/*`.
