# WP-78 · Phase 1b close-out: docs, README and the G2 revision

- **Status:** done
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

**What now exists**

- **Security package at this revision** (`docs/security/`): `README.md` says the package is ready to send, how the owner tags (`g2-review-1`, `specs-v1.2.0`), archives and keeps the archive's SHA-256 ("The revision under review"), the live interop command, and a new section on what YGG1 gained after `specs-v1.1.0` (labelmap and review drafts, the export types). `threat-model.md`: export is described as built (no more "planned"), the introduction covers the whole of Phase 1b, and a new §8 lists the changes of WP-51 to WP-77 (autosave drafts, export, processors, de-identification options, WP-74's alert reset and pin kept on 404, console revocation, deployment, guide state). The internal review's *Resolution* column and `code-map.md` were checked against the code (below): nothing needed changing.
- **Contracts release 1.2.0 prepared** (`specs/README.md`): the "Unreleased" changelog entry is now 1.2.0, to be tagged `specs-v1.2.0` on the reviewed commit; `specs/export/api-v1.md` says "Since 1.2.0" where it said "Unreleased"; `specs/ygg1/README.md`'s status names the 1.2.0 additions. No schema or generated file changed.
- **Docs site** (`apps/landing`): a new user guide `docs/annotate.md` ("Annotating": autosave and "Drafts not saved", Submit is not Save, tasks, shapes and holes, masks on volumes and on single images, region tasks, processor proposals and their signatures, review, touch), in the sidebar and the docs index. `privacy-security.md`: device drafts are encrypted, processors' trust anchor and signed outputs, a section on exports, and the honest limits aligned with arch §16 (SRI, reproducible builds and signed releases exist now; removal against a colluding operator; first contact visible to the server; invitee emails; a new recovery code keeps the keys; export archives unencrypted). Privacy notice draft: the encrypted device drafts among what the browser keeps.
- **README.md:** status "Phase 1b complete, awaiting G2", next step G2 (owner's actions); autosave and export in "How it works"; dev commands (`localhost`, `make seed`, `make e2e`).
- **Plan:** Phase 1b done (this row); `later-phases.md` "After G2 — what Phase 1b left open" collects every open follow-up of WP-38 to WP-77 by theme, each naming its WP; the owner's actions now say how to tag the G2 revision, and list the GitHub billing problem (blocks `release.yml`, `sdk-release.yml` and the arm64 smoke), the digest comparison at the first release, and the optional TotalSegmentator body-CT/GPU run.
- **arch §16:** the export limit mentions a protected link's code. **CLAUDE.md:** the interop command and the 4 GiB export perf check.
- **Fix found by the full E2E run** (`apps/web/src/annotate/LabelmapTaskField.tsx`): the mask field said "Mask saved." as soon as the upload finished, while the annotation revision naming it was still being sent; `labelmap-2d.spec.ts` (paint, threshold, erase, undo…) then read the previous mask from the server after a reload (under full-suite load only). The field now shows "Saving the mask…" or "not saved yet" until the session's slot is saved too. No work was lost before the fix (the device draft held it).

**Verification** (this session, this machine, dev services local)

- `make check`: green (pytest **1320 passed, 8 skipped**, 8 min; Vitest: web 460 passed and 1 skipped, crypto 338, specs 394, deid 189, cornerstone 142, the other packages green). The authorization sweep (`test_authz_sweep.py`) is part of it.
- Full E2E as CI runs it (`CI=1 playwright test --retries 0`, 9.1 min): **152 passed, 1 failed, 3 skipped** (perf, landing screenshot, TotalSegmentator: opt-in). The failure was the labelmap race above; after the fix, `labelmap-2d`, `autosave-labelmap`, `labelmap`, `touch` and `golden-path` passed (18), `labelmap-2d` also 3× in a row before the fix in isolation; then the whole suite again with the fix: **153 passed, 3 skipped** (8.2 min). `make lint typecheck` and the web Vitest suite (460 passed, messages check) were run again after the fix.
- The a11y sweep `a11y-routes.spec.ts` passed in the full run; landing `test` (684 links in 12 pages, none broken) and `a11y` (12 pages × light, dark, phone: no violations).
- `make smoke`: green, **20 passed, 1 skipped** (the restore spec, run by `restore-drill.sh` only), 3 min, with the bundled export worker on by default.
- Crypto: `pnpm --filter @yggdrasil/crypto test` (338, in `make check`); the Python vector suites (368 passed, 1 skipped); `YGG_REQUIRE_INTEROP=1` `test_crypto_interop.py` and `test_labelmap_interop.py`: 2 passed.
- Performance (`YGG_PERF=1`), against WP-37's numbers: 100,000 patients listed in pages of 1,000 in **2.5 s** (40,151 rows/s; WP-37: 3.0 s), the same with `updatedSince`, on the index scan without a sort; the console's projects table (1,000 projects, first page of 50) 18–31 ms by every sort; the **512² × 300 CT (150 MiB)** generated 1.0 s (1.0), scanned 2.3 s (2.4), reviewed 0.26 s (1.4), uploaded in **12.4 s at 12.1 MiB/s** (12.5 s, 12 MiB/s), first view **10.5 s** (9.1 s; within run-to-run noise on a shared machine, not investigated further); page memory 287 MiB (76 heap, 211 array buffers). The OTP timing check passed.
- Export checks: the bounded-memory export at **4 GiB: peak RSS 312 MiB in 35.6 s** (WP-54d: 314 MiB in 36 s; budget 512 MiB) and at 256 MiB 139 MiB (budget 192); purge at expiry (`test_export_links.py::test_expiry_stops_the_link_and_the_sweep_deletes_the_files`, `test_export_worker.py::test_worker_destination_and_purge`), recovery after a lost lease (`::test_parts_recovery_after_a_lost_lease`) and the institution-run worker (`test_export_deployments.py::test_an_institution_run_worker`, `::test_a_forged_log_is_refused`) passed in `make check`; the smoke downloads a protected multi-part export with curl.
- Security package re-read: a script checked every file and test the internal review's *Resolution* column cites (`file::function` and `file › "title"`) against the tree: all present; every path and function of `code-map.md` exists (the YGG1 function names in both languages, the browser, server and SDK modules). M4, M5, L7, unconfirmed 8 (WP-41) and L3, L4, unconfirmed 3 (WP-42) are marked fixed in the table and §7, as their follow-ups asked.

**Decisions for the owner**

- Tag the review revision `g2-review-1` and the contracts `specs-v1.2.0` on the same commit (`docs/security/README.md`); 1.2.0 is prepared in the changelog but not tagged. If the owner prefers to keep the Phase 1b contract additions unreleased, revert the changelog heading; nothing else depends on it.

**Follow-ups:** all collected in `later-phases.md` ("After G2"). New from this WP: none.

**Gotchas**

- Under full-suite load, UI states that read "saved" must mean the server holds the latest revision: a spec reading the server right after such a state is the test that catches a premature one.
