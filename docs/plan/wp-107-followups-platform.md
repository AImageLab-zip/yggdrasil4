# WP-107 · Follow-ups: security, storage, export, keys and console

- **Status:** done-with-followups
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

**What now exists** (architecture §37 is the design record; `later-phases.md` marks every item done or dropped with its reason)

- **Signed inputs** (contracts 1.27.0, YGG1 §6.3 "Processors' outputs under a grant"): `WrittenBy.sealed_key` in `processors/api.py` `input_objects` (grants only); SDK `trust.check_written_by` and `trust.check_member_signature`, used by `runner.py` (`_Run.prepare`, header check by key mode) and `export/worker.py` (`check_header`, `payload`). Tests: `test_runner.py` `test_a_granted_processor_output_needs_its_signature`, `test_a_members_annotation_input_needs_its_authors_signature`; `test_export_formats.py` `test_a_processors_annotation_needs_its_output_signature`; API `test_processor_outputs.py::test_job_end_to_end` (lease `writtenBy.sealedKey`).
- **Web, keys and trust:** `epochSeen` / `epoch-behind` in `crypto/service.ts` (`members.test.ts`); `checkJobStatement` and `jobStatementQuery` (jobs panel alert `job-statement-unverified`); `verifyOutputs` `writer` (R2-I2; `checkOutputs(…, writer)`); job inputs leave out `author-unverified`; statistics leave them out (`stats-unverified`); `AuthorBadge` "Signed with an earlier key"; `forgetUnlisted` + `cachedProjectIds`; `addPasskeySlot` (Passkeys page "Unlock keys with it", badges "Unlocks keys" / "Supports unlocking"); `pages/KeyChanges.tsx` at `/projects/$projectId/key-changes` (tour `key-changes`, a11y route).
- **Names:** `processors/names.tsx` `useVerifiedDescriptors`, `registeredName`, `useRegisteredNames`; `export/WorkersPanel.tsx` `WorkerName`.
- **Manifest survey:** `annotations/migration.py` `Surveyed`, `surveyed_digest`, `check_survey`; `wizard/migration.ts` `surveyedDigest`, `Survey.surveyed`; `ReviewStep` sends it even with nothing to migrate.
- **Storage and export:** `purge.tombstone_orphans` complete-only; `export/api.ts` `draftInProgress`, `DRAFT_ACTIVE_MS`; `export/inputs.ts` `chosen` (by ID up to `BY_ID` = 300); `exports/instance.py` `mark_seen`, `is_live` (migration `0039`); `export/worker.py` `_pixel_grid`.
- **Legal and console:** settings `terms_url`, `privacy_url`; `instance/legal.py` (end and terms notices, task `instance.send_legal_notice`); console `ProjectActions` "Announce the end", `admin/TermsNotice.tsx`; request digest (`notices.send_digests`, periodic `instance.send_request_digests`, migration `0040`, Requests page checkbox); `AuditTable` names user objects; `ygg-admin reset-identity --remove-passkeys`; access log `trace_id`; Biome `noRestrictedImports`; `MPLCONFIGDIR` in the TotalSegmentator image; jobs filters in the URL (`processors/search.ts`).

**Verification**

- `make check`: green (pytest 1982 passed, 8 skipped; every Vitest suite).
- `make e2e`: 191 passed, 3 skipped, 3 failed on the first run: the new console spec (a project name with a space, fixed), `wizard-edits.spec.ts` (now refused as `survey-stale` before the orphan check; spec updated) and `formats.spec.ts` (upload scan timeout under load). Second full run: 193 passed, `formats.spec.ts` timed out on its scan again and then passed alone (2 passed with the seed).

**Deviations and decisions** (taken without the owner; architecture §37)

- Signature checks under grants are a reader rule of contracts 1.27.0, not a YGG1 version (no layout change).
- The epoch floor is per tab and in memory (the trust store format is unchanged).
- The privacy notice's DPO items stay in `privacy.mdx`; an institution with its own notice sets `YGG_PRIVACY_URL`.
- Dropped with reasons in `later-phases.md`: reviewer question 13, an age limit on kept key versions, HMACs of absent accounts' addresses, re-packaging after an input's deletion, older manifest versions' names in tables and a region-table E2E, signed review verdicts, historical snapshot-signer keys and snapshot verification in the export worker, storage spans.

**Follow-ups**

- Deployment and CI items stay deferred with the release work (owner): IPv6 and userland-proxy tests, Caddy's inert headers, the production smoke loading a catalog plugin, the loader patch on upgrade.
- TotalSegmentator on a body CT and a GPU (owner).
- Patients' clinical form answers are surveyed without the `survey-stale` check.
- Italian strings for the new messages (WP-80).

**Gotchas**

- A terms notice emails every project's active admins in the database: in tests and E2E that is every earlier run's admin too (Mailpit fills).
- `writtenBy` without `sealedKey` under a grant is refused: a server older than this change cannot feed per-job jobs another processor's outputs.
