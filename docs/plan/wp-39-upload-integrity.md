# WP-39 · Upload integrity: bound presigned PUTs, pending ownership, aborted uploads

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-A)
- **Depends on:** WP-37
- **Spec:** §4 (quotas, asset rows), §10 (processor uploads); `docs/architecture.md` §8; `specs/processor/api-v1.md`
- **Findings:** M6, L5, L6, L21 and unconfirmed item 4 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

A presigned upload URL stores exactly the bytes the row declares, once; only the member who created a pending asset can upload to it; aborted and abandoned uploads do not hold quota forever.

## Inputs from earlier WPs

- **M6 (medium), verified twice against Garage.** `apps/api/src/ygg_api/storage.py:98-113` signs neither size nor checksum; slots are created in `data/assets.py:222-236`, completed in `:246-279` and re-issued in `:372-403`; processor uploads in `processors/outputs.py:436-457`.
  - Quota bypass: declare 54 bytes, PUT 48 MiB (a member, an annotator's derived asset, or a processor token); a 16 MiB part URL accepts 40 MiB. The asset stays pending, is never swept, and the quota counts only the declared size.
  - Replacement after completion: the still-valid PUT URL (900 s) replaced a completed 153-byte object with 5,242,880 bytes; the row kept its size and SHA-256, and the web client never checks the SHA-256 on download.
  - The fix was probed: signing `ContentLength` and `ChecksumSHA256` makes Garage answer 403 or 400 to other bytes.
- **L5, verified.** `data/assets.py:361-375` with `data/rows.py:128-146`: a same-site member re-requests a slot for someone else's pending asset with its series, size, SHA-256 and role (all visible through `GET …/assets`), gets fresh URLs, and stores their bytes; the audit names the original member.
- **L6, verified.** `instance/purge.py:184-194` aborts stale multipart uploads but leaves `upload_id`; `data/assets.py:395-397` re-issues part URLs for the dead ID, so part PUTs get 404 `NoSuchUpload` and completion is 409 `upload-incomplete` for good, with the quota held.
- **L21 (read only).** `data/routes.py:203-208` and `annotations/service.py:464-481` stamp tombstones with `func.now()` (transaction start). A delete that waited on the project lock behind `request_slots` can carry a time older than an upload URL issued meanwhile, leaving an orphan object once the wait exceeds about 60 s.
- **Unconfirmed 4:** Garage's maximum single-PUT size.

## Scope

- **Bound URLs.** Single PUTs sign `ContentLength` and `ChecksumSHA256` (the row's SHA-256, base64). Multipart parts sign their `ContentLength`; also bind each part's SHA-256 if Garage verifies part checksums (test it; otherwise the whole-object checksum is verified at completion, below). Add `x-amz-checksum-sha256` to the bucket CORS allowed headers (dev and production init).
- **Clients send the bound headers:** the web uploader and the SDK's output uploads. If the processor API's slot object needs to tell the client which headers to send, add an optional `headers` map to the upload slot schema (a minor contract change, in the `specs/README.md` changelog's Unreleased entry).
- **Completion verifies** size and checksum (`HeadObject` with checksum mode, or the multipart composite checksum); a mismatch is 409 `checksum-mismatch` and the object is deleted.
- **Pending ownership:** store who created a pending asset (migration); re-issuing URLs for a pending asset is allowed only to that member or processor (others get the same answer as an existing ID).
- **Aborted uploads:** the stale-upload sweep clears `upload_id` after aborting; a re-issue on a missing upload creates a new one.
- **Abandoned uploads:** a sweep deletes pending assets older than the PUT expiry plus a margin (setting, default one day), their objects and their quota.
- **Downloads:** the web client checks the SHA-256 of whole-object downloads against the row (range reads keep relying on per-chunk AEAD).
- **L21:** tombstone and deletion times use `clock_timestamp()` taken after the project lock.
- **Unconfirmed 4:** measure Garage's largest accepted single PUT; record it in `docs/architecture.md` §8 (signed lengths bound it either way).

## Out of scope

Who may delete a derived asset (WP-40). Storage host headers (WP-38).

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- `apps/api/tests/test_upload_integrity.py` (real Garage), one test per review scenario:
  - after `/complete`, the old PUT URL with other bytes is refused, and the stored object still matches the row;
  - a pending slot's PUT with more bytes than declared is refused (single PUT and a part);
  - an annotator's derived slot with more bytes than declared is refused;
  - another member's re-request of a pending asset's slot is refused, and the creator's still works;
  - after the stale-upload sweep aborts a multipart upload, re-requesting the slot gives part URLs that accept the parts and completion succeeds;
  - completion with an object whose checksum differs is 409 `checksum-mismatch`;
  - the abandoned-upload sweep removes an old pending asset and frees its quota.
- `test_processor_outputs.py`: the same size and checksum binding for processor uploads; the SDK's upload sends the bound headers (SDK tests).
- A concurrency test for L21: a delete that waits on the project lock gets a tombstone time later than a slot issued while it waited.
- Web: a Vitest that a downloaded object whose SHA-256 differs from the row is rejected.
- `make check` and `make e2e` (upload, labelmap, processors, golden path) are green; `make gen` has no drift.

## Handoff notes

*Written by the session that executes this WP.*
