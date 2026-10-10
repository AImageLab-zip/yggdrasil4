# Yggdrasil 4: G2 cryptography review, round 2

The second round (R2) of the G2 cryptography review: a verification round of the fixes of the [first round](g2-review-1.md), and of the design of the export and job statements (YGG1 1.3). It re-checks every round-1 finding and the pre-review findings round 1 reopened (Part A), and adds one medium, two low and three informational findings.

- **Revision:** `main` @ `c65df3b` (`c65df3ba87781c61fbfe58ae19709dd601695c53`, the merge of PR #112, which closed round 1's fixes). Line numbers in the findings refer to it.
- **Date:** 10 October 2026.
- **Mode:** read-only, with attack scripts and tests run outside the repository. Each finding names its evidence; the reviewer's scripts are not in the repository, and the regression test that replaces each one is named in its *Resolution* line.
- **Tests run at the revision, all passing:** `pnpm --filter @yggdrasil/crypto test` (449), `uv run pytest sdk/python-processor/tests` (623 passed, 1 skipped by design), the live interop check with `YGG_REQUIRE_INTEROP=1` (2), the web app's unit tests (499 passed, 1 skipped), the API's live tests of export workers, exports, processors, the processor SDK, export links and passkeys (77 passed, 1 skipped). A differential test between TypeScript and Python found 0 mismatches: 6000 mutated records, 600 random logs with IDs reused across kinds, 5000 mutated or re-signed statements, 3000 output signatures of versions 1 and 2, removed processors included. No random log reached a former member's state; `keys-log.json`'s negatives cover it.
- **Severity:** H (high), M (medium), L (low), I (informational).
- **Resolution:** each finding has a *Resolution* line, and the table at the end sums them up. One PR (#113, branch `g2r2/1-fixes`) fixes R2-M1 and documents the rest.

**Count by severity:**

| Severity | Findings |
| --- | --- |
| Medium | 1 |
| Low | 2 |
| Info | 3 |

## Verdict

G2 could not pass at `c65df3b`: R2-M1 is open, the fix of R1-M3 does not hold for full-project processors. Its fix is SDK code and a clarification of YGG1 §6.3, with no format change. R2-L1 and R2-L2 are to be fixed or documented. Everything else of round 1 holds, R1-H1 and G2-H2 included. G2 can pass once R2-M1 is fixed with a regression test and R2-L1 and R2-L2 are fixed or documented.

## Part A: round 1's resolutions, verified

| Finding | Verdict | Evidence |
| --- | --- | --- |
| R1-H1 / G2-H2 | Holds | Round 1's repro, re-run unchanged, is refused ("the export statement does not match the export"). `verify_export_statement` (`sdk/python-processor/src/yggdrasil_processor/crypto.py:2064-2106`) binds the root, the export ID, the worker's registration, the destination, the days and the parameters' ID, epoch and SHA-256; the signer must be a current admin (a demoted one is refused); the check runs before any key opens (`export/worker.py:1491-1498`). That an export's inputs are not in the statement is documented correctly (YGG1 §6.3, limit 19). |
| R1-M1 | Holds | Both round-1 repros fail with `reset-rollback`; four new bypasses (404 then rollback; forget twice and reload; alert, 404, reset; a partial log after a 404) are refused. The pin survives `forgetProject` (`apps/web/src/crypto/service.ts:1886-1896`); a forced replay of a pre-1.3 state from `seq` 1 must match the pinned head's hash (`continueLog`, 650-675). |
| R1-M2 | Holds | The repros (ID collision, invitation collision, pending rotation, Python replay) are refused by both replayers, and the web review returns `unknown` for a colliding candidate. Reuse in either direction, a former member's or a removed processor's ID included, a processor re-registered under its own ID and the removal of an unknown ID are refused or harmless. |
| G2-I2 | Holds | `apps/web/src/crypto/keyChanges.ts:31-104` reads each record against the state before it. |
| R1-M3 / G2-L3 | **Partially** (R2-M1) | Per-job access holds, all twelve round-1 variants hold, and a full-project job with a member-style asset `sealed` to the epoch is refused. A full-project job with a grant the server made is not. |
| R1-M4 | Holds | `apps/web/src/processors/inputs.ts:203-210`, `283-289`; `processors/api.ts:259-271`; `processors/trigger.ts:91-116`. |
| R1-L1 | Holds | `apps/web/src/export/api.ts:77-91`, `192-227`, `305-314`. |
| R1-L2 | Holds for later epochs; YGG1 §6.2 overstated it (R2-L1) | `packages/crypto/src/output.ts:137-144`; `crypto.py:1749-1757`. |
| R1-L3 | Holds | `apps/web/src/pages/Members.tsx:229`; `rotateProjectKey`, `service.ts:2106-2121`. |
| R1-L4 / G2-L5 | Holds | `apps/api/src/ygg_api/auth/passkeys.py:234-255`; no encoding variant gets through. |
| R1-L5 | Holds as stated; a gap remains (R2-L2) | Founders are known by account only. |
| R1-L6, R1-I3 | Documented correctly | Limits 8, 22, 23; question 9. |
| R1-L7 | Holds | `service.ts:462-505`. |
| R1-L8 | Holds for `type`; status documented | Limit 19. |
| R1-L9 | Holds per session, as documented | YGG1 §4.1, limit 19. |
| R1-L10, R1-L11, R1-L12, R1-I1, R1-I2 | Hold | |
| R1-I4 to R1-I7 | Documented or fixed as recorded | |
| Other pre-review findings | No regression | |

Also checked and sound: the canonical encoding of §6.3 (22 negative export vectors and 24 negative job vectors, in both languages); domain separation (`YGG1-REC`, `-BUNDLE`, `-KEYS`, `-OUT`, `-EXPORT` and `-JOB` differ at their sixth byte, and decoding one as another is `malformed`); signers (a current admin for exports, a current member for jobs); the grants digest (independent of order, binds the sealed keys' bytes, refuses duplicates, and absent grants and a count of 0 are told apart); no downgrade to version 1 output signatures (the version byte; stripping the statement hash breaks a version 2 signature; version 1 only for the failure details of a refused job, bound to its job ID); `check_written_by`; the web app's job statements sign exactly what it posts; a removed processor's job statement still verifies in the library (not a finding).

## Findings

### R2-M1 — A full-project processor opens any grant in its lease, so forged inputs run under a genuine job statement

- **Location:** `sdk/python-processor/src/yggdrasil_processor/runner.py:440-441` (`object_key` returns `open_grant` before `check_key_mode`, line 448); `runner.py:361-376` (grants digested for per-job access only; full-project access expects `u8(0)`); the asset header check (571-578) and the annotation path (653-655) call `check_written_by` only for mode `sealed`. It contradicts YGG1 §2.3 and §6.3, threat model §3 and limit 20.
- **Attack (public data only):** the server keeps a member's real full-project job statement, replaces an input asset, annotation or entity with one sealed under a key K of its own, and delivers K as a `bound-object-key-grant` (HPKE base mode) to the processor's public key with the public root. The job succeeds, the function reads the forged bytes, and the results are signed version 2 under the real statement. The suite's `test_a_job_no_member_asked_for_is_refused` tried full-project forgeries only with `sealed` keys.
- **Fix:** in `object_key` and every input path, accept a grant only for a per-job registration, whose grants the statement digests; refuse any granted input under full-project access (honest flows never produce one: the reference server answers `grants-not-allowed`, `apps/api/src/ygg_api/processors/job_routes.py:237`). Optionally refuse an ungranted input on a per-job registration. YGG1 §6.3 step 2: "a full-project processor requires `u8(0)` and opens no granted key". Add grant variants for assets, annotations and entities to the R1-M3 test; correct limit 20.
- **Scope:** SDK code, spec text, docs.
- **Resolution:** **Fixed** (PR #113). `object_key` (`sdk/python-processor/src/yggdrasil_processor/runner.py`), the one function every input path (assets, annotations, entities) takes its key from, refuses an input with a granted key when the registration has full-project access, and an input without one when it has per-job access, before anything is opened; the job fails with "… comes with a granted key, but this processor has full-project access: its job statement covers no grants". The job parameters keep their grant, which the statement covers for both kinds of access. The export worker has no analogous path: it opens every key, the parameters' included, only as an `export-key-grant` bound to the root and the export ID, after its statement verified (`open_grant`, `export/worker.py`), and has no epoch key. YGG1 §6.3 step 2 states it as a reader rule (a full-project processor requires `u8(0)`, opens no granted key and MUST refuse a granted input of any kind; a per-job processor opens only granted keys), and "What a statement does not cover"; recorded as a clarification of contracts release 1.4.0 with no wire, schema or vector change (`specs/README.md`, changelog). Threat model §3, §4 ("Processor"), limit 20 and §11; architecture §4.4 ("Job statements"); the SDK's README ("Inputs"). Tests: `sdk/python-processor/tests/test_runner.py::test_a_job_no_member_asked_for_is_refused` gains the variants `granted-asset`, `granted-series` and `granted-annotation`, each for per-job (the forged grant breaks the statement's digest) and full-project access (refused as granted); before the fix the three full-project variants ran the function on the forged input. The reviewer's two repros now fail: the job fails and the function never runs.

### R2-L1 — YGG1 says a removed per-job processor's outputs verify "until the next rotation"; outputs sealed to the removal epoch verify for ever

- **Location:** `specs/ygg1/README.md` §6.2 ("Removed processors"); R1-L2's resolution in [g2-review-1.md](g2-review-1.md). The check is only `epoch > removedEpoch` (`packages/crypto/src/output.ts:137-144`, `crypto.py:1749-1757`).
- **Evidence:** a processor removed at epoch 1, the project rotated to epoch 2; a new output sealed to epoch 1 (whose public key is public), signed with the removed processor's key and any version 2 statement hash, is accepted. The same holds for a removed full-project processor at its removal epoch. Only the "removed processor" mark distinguishes them.
- **Fix:** correct §6.2, the threat model's limits and R1-L2's resolution: such outputs keep verifying indefinitely, and only the mark tells them apart. Optionally show a removed processor's outputs as unverified, or require a statement signed before the removal.
- **Scope:** spec text, docs (code optional).
- **Resolution:** **Documented** (PR #113). YGG1 §6.2 now says that an output sealed to an epoch up to and including `removedEpoch` keeps verifying indefinitely, after any number of rotations and for either kind of access, that it cannot be told apart from one the processor wrote while registered, and that a reader SHOULD mark every output of a removed processor whatever its epoch; recorded as a clarification of contracts release 1.4.0. The web app already does: a proposal's author reads "… (removed processor)" for any output whose signer the verified log removed, whatever its epoch (`apps/web/src/processors/names.tsx`, tested in `apps/web/src/processors/processors.test.ts`), so no code changed. New threat-model limit 24; R1-L2's resolution annotated. Requiring a statement signed before the removal would need the log to order statements, which no format version does.

### R2-L2 — A project's founder is known only by account ID, never by email, so R1-L5 still applies to founders

- **Location:** `apps/web/src/crypto/keyChanges.ts:46-55` (the founding record has no email), `147-170` (`keysSeenIn` files emails only from invitation admissions); `apps/web/src/crypto/service.ts:1060-1075` (`review`). The docs claimed more: `docs/architecture.md` §4.5 and threat model §4.
- **Evidence:** the client replayed project P, founded by Alice; as an admin of Q it invites alice@x.org. Server keys under Alice's account ID need a code; under a fresh account ID they are wrapped automatically, Q's epoch key going to the server's keys with no safety code. The common case is a principal investigator who founded one project and is invited to another.
- **Fix:** narrow the docs (founders known by account only), or treat an invitation whose email the server lists for a seen account as a known person (a lying server can then only add confirmations). In a later format version, the founder's email in the founding record.
- **Scope:** docs (code optional, spec later).
- **Resolution:** **Documented** (PR #113). The code option needs the server's email for the founder's account at the time the client sees the founder, and the one listing that has it (a project's members) is an admin's: a member who is not an admin of P never sees it, and a lying server omits it, so it would cover only the case where the server is honest. Threat model limit 3 and §4 ("Operator") and architecture §4.5 now say that a project's founder is known by account only, why, and to compare a safety code with such a person; a later format version can carry the founder's email in the genesis record. R1-L5's resolution annotated.

### R2-I1 — The web app does not verify the statement an output binds

`apps/web/src/processors/api.ts:233-236` hashes the server's `job.statement` for log lines without checking its signature; YGG1 §6.2 says a reader that shows what a job was asked to do SHOULD verify it. The app shows nothing from the statement today, so there is no impact.

- **Resolution:** **Noted** (PR #113): to fix when the app shows a job's parameters or targets from its statement.

### R2-I2 — `verifyOutputs` accepts any registered processor's signature on a derived asset

`apps/web/src/crypto/service.ts:1655-1677` tries every processor of the log, with no filter by the processor that the naming payload names. The signature binds the object ID, so nothing is misattributed.

- **Resolution:** **Noted** (PR #113): requiring the processor of the naming payload is an optional tightening for later.

### R2-I3 — An institution can register the bundled descriptor's bytes under its own keys and be labelled "This server's worker"

`apps/web/src/export/api.ts:77-91`: bundled-ness is pinned by the descriptor's hash (R1-L1), so a registration that uses the bundled descriptor with an institution's keys is shown as the operator's. It errs toward the warning.

- **Resolution:** **Noted** (PR #113): it is the safe direction; architecture §18 may mention it with the next change to export.

## Tracking and resolution

| Finding | Resolution |
| --- | --- |
| R2-M1 | Fixed (the SDK runner refuses a granted input under full-project access and an ungranted one under per-job access; YGG1 §6.3 step 2 clarified, contracts release 1.4.0; PR #113) |
| R2-L1 | Documented (YGG1 §6.2 clarified; limit 24; the existing mark covers every epoch; PR #113) |
| R2-L2 | Documented (founders known by account only: limit 3, threat model §4, architecture §4.5; PR #113) |
| R2-I1 | Noted (PR #113) |
| R2-I2 | Noted (PR #113) |
| R2-I3 | Noted (PR #113) |

## Final verification (revision `89616cb`)

A last read-only pass on `89616cb` (PR #113 merged) re-ran round 2's repros unchanged: both fail, and the job fails before the function runs. It also tried five nearby bypasses, all refused: a granted annotation labelled as a processor's output, a grant sent with `mode: derived`, `mode: "grant"` with no grant, the grant renamed and the input relabelled `sealed`, and a per-job lease with its grant stripped. It confirmed that the access mode comes from the replayed, root-anchored log (`trust.py` cross-checks the context), so a lease cannot switch a job between per-job and full-project. The export worker opens only `export-key-grant` keys bound to the root and the export ID, through one function. The diff `c65df3b..89616cb` adds no new flaw, and the R2 documents match the code. Tests at `89616cb`: `@yggdrasil/crypto` 449 passed; SDK 629 passed, 1 skipped by design; the live interop check (`YGG_REQUIRE_INTEROP=1`) 2 passed; web 499 passed, 1 skipped.

One informational note, R3-I1: the pre-review's tracking row for G2-L3 did not name R2-M1 and PR #113. Fixed with this record.

**Verdict: G2 passes at `89616cb`.** No high or medium finding is open in the three records ([g2-pre-review-2026-10.md](g2-pre-review-2026-10.md), [g2-review-1.md](g2-review-1.md), this one), and every low finding is fixed or documented as a limit in [threat-model.md](threat-model.md).
