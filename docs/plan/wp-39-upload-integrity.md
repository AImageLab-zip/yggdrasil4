# WP-39 · Upload integrity: bound presigned PUTs, pending ownership, aborted uploads

- **Status:** done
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

**What exists**

- **Bound URLs** (M6), `apps/api/src/ygg_api/storage.py`:
  - `presign_put(key, size, sha256)` signs `ContentType`, `ContentLength` and `ChecksumSHA256`; `put_headers(sha256)` lists `Content-Type` and `x-amz-checksum-sha256` for the slot. Garage answers 403 to another length (or another checksum header) and 400 `InvalidDigest` to other bytes under the signed checksum; a PUT without the header is 400.
  - `presign_upload_part(key, upload_id, n, size)` signs the part's `ContentLength`.
  - `stored_sha256(key)` (HeadObject with `ChecksumMode=ENABLED`; only a full-object checksum counts) and `sha256(key)` (reads and hashes the object in a thread).
  - CORS allows `x-amz-checksum-sha256` (`CORS_ALLOWED_HEADERS`; dev and production both run `storage-bootstrap`).
- **Slots and completion**, `apps/api/src/ygg_api/data/assets.py`: `upload_for` binds each URL to the row's size and SHA-256 (the last part to its own length); `prepare_upload` gives a pending asset a live multipart upload, starting a new one when ListParts answers `NoSuchUpload`; `finish_upload` returns a `Refusal` (`size-mismatch` 422, or `checksum-mismatch` 409 after comparing the stored checksum of a single PUT, or the digest of the object read back for multipart uploads), deleting the object first. `processors/outputs.py` uses the same helpers; its `PutSlot.headers` now carries the checksum.
- **Pending ownership** (L5): `assets.creator_user_id` / `assets.creator_processor_id` (migration `0012_asset_creators.py`, check `ck_assets_one_creator`, backfilled from job outputs and `asset.upload` audit actors; spec §4 lists the column). `assets.mine()` gates re-issue (409 `id-taken` for anyone else) and member completion (403 `forbidden`). A re-issue sets `updated_at`.
- **Aborted uploads** (L6), `instance/purge.py`: `abort_stale_uploads(db, storage, now, prefix)` clears `upload_id` of the asset whose upload it aborted (commit per upload); a re-issue on an upload storage dropped (lifecycle rule) creates a new one.
- **Abandoned uploads**: `tombstone_abandoned(db, settings, now)` tombstones live pending assets whose `updated_at` is older than `YGG_PENDING_ASSET_TTL_SECONDS` (default 86,400; a settings validator requires it to exceed `YGG_S3_PRESIGN_EXPIRY_SECONDS` + 60), audited `asset.delete` with no actor; the purge then deletes the objects and aborts the uploads. Wired into `purge_sweep`; partial index `ix_assets_pending`.
- **Deletion times** (L21): `db.locked_now(db)` (`clock_timestamp()`), taken after the project lock by the patient, study, series and asset deletions; `annotations.service.tombstone(..., at=)` defaults to `clock_timestamp()`.
- **Clients:** the web upload client (`apps/web/src/upload/client.ts`) sends a single PUT's slot `headers` (parts send `Content-Type`) and re-uploads on `checksum-mismatch`. The SDK, the seed and the E2E helpers already sent the slot's headers (WP-38). The web asset loader (`apps/web/src/data/assets.ts`) checks the whole container's SHA-256 against the row on the first whole read of an asset (`AssetIntegrityError`), then serves later reads from its cache; range reads are unchanged. `@noble/hashes` is now a web dependency (incremental SHA-256 over the runs).
- **Contract:** `specs/processor/api-v1.md` documents the bound headers and the new problem type `checksum-mismatch` (409); `specs/README.md` changelog, Unreleased. No schema change (`putSlot.headers` already existed).

**Regression tests, and what they did on the unfixed code** (`apps/api/tests/test_upload_integrity.py`, written first and run against `main`'s source)

- `test_the_put_url_cannot_replace_a_completed_object`: the old PUT URL **accepted** other bytes after `/complete` (200; the object was replaced). Now 400/403 and the object still matches the row.
- `test_a_put_with_more_bytes_than_declared_is_refused` and `test_a_part_with_more_bytes_than_declared_is_refused`: 1 MiB more than declared, and 6 MiB to a 5 MiB part URL, **stored** (200). Now refused (Garage answers 403, or closes the connection on a large body), nothing stored.
- `test_an_annotators_derived_slot_is_bound_too`: an annotator's derived slot **stored** 1 MiB against a 54-byte declaration. Now refused.
- `test_completion_refuses_an_object_whose_checksum_differs` (single PUT) and `…_multipart_bytes_…` (a part with one flipped bit): completion answered **200**. Now 409 `checksum-mismatch`, the object deleted, and a re-upload completes.
- `test_only_the_creator_gets_urls_for_a_pending_asset`: another admin's re-request with the listed size and SHA-256 got **201** and fresh URLs. Now 409 `id-taken` (and 403 on completion); the creator's still works.
- `test_a_slot_on_an_upload_storage_dropped_starts_a_new_upload`: after the upload was aborted behind the API's back, the re-issued part URLs **failed** (Garage closed the connection: `NoSuchUpload`). Now a new upload is started and completion succeeds. `test_a_slot_after_the_stale_upload_sweep_starts_a_new_upload` checks the sweep's path (`upload_id` cleared); it was written after the signature change, so it did not run on `main` (the lifecycle-rule test above shows the same bug).
- `test_the_abandoned_upload_sweep_frees_the_quota`: **no sweep existed** (`AttributeError`). Now the old pending asset is tombstoned, the quota admits a new slot, the object is purged and `asset.delete` is audited.
- `test_a_deletion_that_waited_on_the_lock_is_stamped_after_it` (L21): a series deletion queued behind a held project lock was stamped **09:42:53.091**, before the lock holder's time 09:42:53.347. Now later.
- `test_processor_outputs.py::test_output_urls_store_only_the_declared_bytes`: on `main`'s source the slot's `headers` had **no checksum** (failed at that assertion); now longer or other bytes are refused for PUT and part URLs, and completion answers 409 `checksum-mismatch`.
- SDK, `sdk/python-processor/tests/test_runner.py::test_uploads_send_the_bound_headers`: the fake API now binds put slots like the server (refusing a PUT without the matching checksum); the runner sends `x-amz-checksum-sha256` equal to the container's SHA-256. It passes on the unchanged SDK, which already sent the slot's headers.
- Web, `apps/web/src/data/assets.test.ts`: with the loader from `main`, a stored object differing from the row by one byte **resolved** with the altered plaintext; now `AssetIntegrityError`, and nothing is cached.
- Existing tests that wrote wrong sizes through presigned URLs (`test_data.py`) now write past them through the internal client, as a storage that ignored the signature would; `test_storage.py` checks the CORS preflight for `x-amz-checksum-sha256`.

**Unconfirmed item 4 (measured):** Garage v2.4.1 accepted single presigned PUTs of 1 GiB, 5 GiB, 5 GiB + 1 MiB and 8 GiB (streamed, signed `Content-Length`), so it has no 5 GiB limit of its own. Signed lengths bound every PUT; recorded in `docs/architecture.md` §8.

**Verification** (all run in this session)

- The regression tests above, on `main`'s source first (10 of 11 failed as described; the stale-sweep test was not run there), then on the fix: `test_upload_integrity.py` 11 passed.
- `make check`: green on the final commit (lint, typecheck, every Vitest suite: web 305, specs 308, crypto 181, …; pytest **843 passed, 2 skipped**).
- `make gen`: no drift (`openapi.json` and `schema.d.ts` regenerated and committed).
- `make e2e`: **61 passed, 2 skipped** on `f8acbd6` (everything but the last refactor, which moved the stored-checksum read into the completion HEAD; pytest covers it). On the final commit, four runs on a machine with a load average of 9–16 from other work: every upload, ingest, labelmap, processor and golden-path spec passed in all four, and each run had one or two failures elsewhere, each time a different one: `console.spec.ts` "deleting a project…" (twice; the toast check WP-53 lists as flaky on an accumulated `ygg_e2e` database; in the trace checked, the DELETE had answered 204), `projects.spec.ts` (axe passes past the 60 s timeout), and test setup in `wizard.spec.ts` and `requests.spec.ts` failing with Node's `fetch failed: other side closed` before any upload. A first run, under a load average of 16, had nine such failures.
- Garage probes (scratch scripts, objects deleted): signed length and checksum behaviour, part checksums, the largest single PUT.

**Deviations and decisions**

- **Parts are bound by length, not digest.** Garage does verify part checksums (tested: 400 `InvalidDigest`; with `ChecksumAlgorithm=SHA256` on the upload every part must carry one), but the server does not know the parts' digests: neither contract declares them, and the frozen processor contract gives parts no headers. Declaring them would also leave the whole-object SHA-256 unbound. So completion reads a multipart object once and hashes it (the WP's fallback), which also covers objects written without a checksum. The read happens under the project lock (a few seconds per GiB from a local Garage).
- **`size-mismatch` stays 422** (clients and the processor contract already know it); the new `checksum-mismatch` is 409, as the WP says.
- **Completion by someone other than the creator is 403**, not `id-taken`: the WP only fixed the answer for re-issue; completion was the other way to act on someone else's pending upload (and audit it under one's own name).
- **Pending assets reserved before migration 0012 have no creator**: nobody re-issues or completes them, and the abandoned sweep removes them after a day. Complete assets got their creator from the audit chain, for WP-40.
- **The abandoned sweep counts from `updated_at`**, which a re-issue sets, rather than from `created_at`: an upload resumed with fresh URLs is not swept under the client.
- **`abort_stale_uploads` takes a prefix**, and the tests pass their project's: the dev bucket is shared with other checkouts, and the old test aborted every stale upload in it.

**Follow-ups**

- WP-40 can use `creator_user_id` / `creator_processor_id` for "only its creator or an admin may delete a derived asset".
- The deletion route itself (`DELETE …/assets/{id}`) does not check the creator; that is WP-40's scope (M7).

**Gotchas**

- Garage closes the connection when a body exceeds the signed length by much (httpx `ReadError`/`WriteError`) instead of answering 403: tests treat a transport error as a refusal.
- `HeadObject` returns `ChecksumSHA256` only with `ChecksumMode=ENABLED`, and only for objects stored with one (single PUTs that sent the header); a multipart object has none unless the upload was created with a checksum algorithm, and then it is a composite.
- Browsers cannot set `Content-Length`; they send the body's exact length, which is what the URL signs.
