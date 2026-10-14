# WP-100 · Annotation signatures

- **Status:** done-with-followups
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

**What exists now** (architecture §35 is the design record)

- **YGG1 1.7** (`specs/ygg1/README.md` §6.5, §9.4, §14.1): annotation signatures, domain `"YGG1-ANNOT"`: root, signer, the annotation's author, annotation, revision, epoch, SHA-256 of the payload's `annotation-payload` context, consensus rule (empty for a reader's), `derivedFrom` (sorted, distinct, ≤ 65535) and SHA-256 of the sealed payload. Replay keeps **retired keys** (`LogState.retiredKeys` / `retired_keys`: each key a key change replaced or a removal ended, with the epoch current then); a signature verifies under the signer's current key or a retired key whose `untilEpoch` ≥ the payload's epoch.
  - TypeScript `packages/crypto/src/authorship.ts` (`annotationMessage`, `signAnnotation`, `verifyAnnotation` → `{current}`); Python `yggdrasil_processor.crypto` (`AnnotationSignature`, `annotation_message`, `sign_annotation`, `verify_annotation` → bool current).
  - Vectors `specs/ygg1/vectors/annotation-signatures.json` (generated in `gen-v11-vectors.ts`; 5 positive, 17 negative, 6 invalid) checked by `packages/crypto/tests/annotations.test.ts` and `sdk/python-processor/tests/test_crypto_annotations.py`; `keys-log.json`'s state lists `retiredKeys` (both languages compare it).
- **Contracts 1.24.0:** `common/v1` `MemberSignature` (`user`, `signature`); `processor/api/lease-v1` `annotationObject.signedBy`; `export/native-v1.md` §5 annotation documents' `signedBy`. Fixtures in `lease-v1` (valid `per-job.json`, invalid `member-signature-without-signature.json`).
- **API** (migration `0037`): `annotation_revisions.signed_by`, `member_signature` (plaintext, spec §4 updated), check constraints (both or neither; derived key mode only). `Payload.signedBy` in and out. `service.check_member_signature` runs on create (after the insert's checks), revise and manifest-edit migrations: 422 `signature-required`, 422 `invalid-signature` (not the caller's, or does not verify against the replayed log). Leases carry `signedBy`.
- **Export worker** (`export/worker.py` `check_author`): verifies every member annotation's `signedBy` against its replayed log and that the signer is the envelope's writer (`migratedBy`, who must be an admin, else the actor; anyone for a consensus); otherwise the export fails (`TrustError`). Documents gain `signedBy` (`native.annotation_document`).
- **Web:**
  - Worker `sealAnnotation(projectId, {annotationId, revision, context, consensus, derivedFrom}, plaintext)` seals and signs in one call; `annotate/api.ts` `sealPayload` uses it (task panel, consensus, wizard migration). Revising a consensus passes its rule (signed, not sent).
  - `openAnnotations` returns `authorship` for member payloads (`crypto/data.ts` `authorshipOf`: verified with signer and current/retired key, or `unsigned`, `invalid` with the YGG1 code, `not-the-writer`); `encryptedPayload` passes the writer (`migratedBy` ?? author; null for a consensus), consensus and `derivedFrom`.
  - `annotate/Authorship.tsx`: `AuthorBadge` ("Author not verified", `data-guide="annotation-author-unverified"`) and `AuthorProblem` (`annotation-author-problem`) in review items and the recorded consensus; Accept disabled for them.
  - Exports and snapshots leave unverified annotations out (`author-unverified` in `leftOut`).
  - The trust store replays a state kept without `retiredKeys` from `seq` 1.
  - Guides: the workspace tour's review step mentions signatures; "what's new" entry `signatures`.
- **Docs:** spec §4 and §6 (always on, as built), architecture §35 and a §16 limit, landing `privacy-security.md` ("Answers are signed by their authors") and `export.mdx`.

**Verification**

- `make check`: green (every Vitest suite; pytest 1931 passed, 8 skipped).
- `pnpm --filter @yggdrasil/web exec playwright test signatures multi-annotator --project chromium`: 6 passed (the forged author flagged in review with Accept disabled and axe clean; the honest one verified; multi-annotator's export documents name their signers: the readers and the admin's consensus, verified by the bundled export worker).
- `make e2e`: 173 passed, 3 skipped (opt-in), 13 failed and 1 did not run, while this PR's CI ran on the same host (load average about 70): 12 upload, ingest, wizard and key-change specs timed out, and `signatures.spec.ts` expected the "signed by another member" reason where binding the author (added late) makes the relabelled row's signature fail, "does not verify" (spec fixed). With CI stopped, those 12 spec files and the fixed signatures spec ran again: 44 passed and `formats.spec.ts` timed out on its upload scan, then passed alone (2 passed with the seed).

**Deviations and decisions** (taken without the owner)

- **Always on**, not optional as spec §6 had it (spec updated). No compatibility path: revisions written before 1.7 read as unsigned and are flagged, as development data only (WP-108 precedent).
- **Retired keys verify** earlier work (`current: false`), bounded by the epoch at retirement, rather than flagging every annotation of a member who started over or left. Limit (architecture §16): whoever keeps a retired key can sign revisions of epochs up to its retirement; the reference server refuses non-current epochs.
- **The server verifies too** (as for snapshot statements), last among the write checks; readers do not rely on it.
- **Unverified content stays visible**, marked, rather than hidden as an unverifiable processor proposal is: only its author is in doubt, and the content is still bound to its target and task by the AEAD.
- **Consensus revisions**: any reviewer may revise a consensus, so readers accept any log member as its signer and show who.
- **The author is signed** besides the signer, so a migrated revision (signed by the admin) cannot be relabelled as the admin's own annotation, nor an admin's own annotation presented as a migration of someone else's; a migration must be signed by an admin of the reader's log.
- **What is signed** excludes status and time (server's word); reviews' verdicts are unsigned.

**Follow-ups**

- Processors verify members' signatures of their annotation inputs (the lease carries `signedBy`; `runner.py` does not check it yet).
- Statistics and processor job inputs do not filter unverified authors; the task panel's own answers show no badge (the author's own browser signed them).
- Signed review verdicts (accept/reject), if wanted: today a status is the server's word.
- A reader-side mark for revisions verified under a retired key ("written with an earlier key") is not shown.
- Italian strings for the new messages (WP-80).

**Gotchas**

- The server checks the signature last on create: tests that expect another 422 can send an unsigned body; tests that expect success must sign (`apps/api/tests/test_annotations.py` `Lab.sign`, `Lab.signed_body`, `Lab.post`; `signing.signed_payload` and the client registry `signing.register`/`signer_of`).
- E2E fixtures sign in `fresh.ts` (`signedPayload`); the SDK fakes sign as the fake's admin (`fake_export_api.annotation`), so all their annotations have one reader.
- A migration revision is signed by the publishing admin over the previous revision's `derivedFrom` and consensus rule.
