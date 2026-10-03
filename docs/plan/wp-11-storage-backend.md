# WP-11 · Data hierarchy, encrypted storage, seed

- **Status:** todo
- **Phase:** 0 — Foundations
- **Depends on:** WP-10 (the seed script also uses `packages/crypto` from WP-02 and WP-03)
- **Spec:** §3, §4 (Patient, Study, Series, Asset rows), §5 (64 KiB chunks, range reads), §7 (de-identification receipts); `docs/architecture.md` §4.2–§4.4, §5, §8

## Goal

The server side of the data hierarchy: ciphertext-only storage, presigned transfers and quotas. Plus a seed script that builds a realistic encrypted demo project, so that viewer and data-layer WPs can start before the upload UI exists.

## Scope

- **Tables:**
  - patients (site, created, completion flags);
  - studies (patient, ordinal);
  - series (study, modality plugin ID, asset count, total bytes, de-identification receipt);
  - assets (series, object key, ciphertext size, ciphertext SHA-256, chunk size, sealed key if any).
  - Each row has `enc_meta` plus its epoch and key mode, and an ID that is a client-generated UUIDv7 (validated by the server).
- **Site scoping** is enforced in every query.
- **Upload:**
  - a batch slot request for N assets returns a presigned PUT, or multipart part URLs above a threshold;
  - completion checks the size with HEAD and completes multipart uploads via ListParts;
  - the quota is checked at slot time and again at completion;
  - uploads are refused unless the project is `active`.
- **Download:** batch presigned GET URLs with a short TTL. Range reads work on them.
- **Bulk lists** for patients, studies, series and assets: `updated_since` plus cursor pagination, returning the ciphertext columns.
- **Project secrets:** named encrypted blobs per project (for example the de-identification UID secret).
- **Deletion:** soft delete (tombstones). WP-32 adds the purge.
- **`make seed`:** `scripts/seed.ts`, run with Node, uses `packages/crypto` and the real API.
  - Creates dev users (via `ygg-admin` and OTP from Mailpit), a project with epoch 1 and wraps, sites, and synthetic encrypted data:
    - a small generated DICOM CT series;
    - a NIfTI volume;
    - a PNG.
  - Writes the dev users' recovery codes to `.seed/` (gitignored).
  - Safe to run repeatedly.

## Out of scope

The client upload UI (WP-21) and client-side index decryption (WP-19).

## Design notes

- Object keys are `p/{project_id}/a/{asset_id}`.
- The API never sees plaintext and never proxies bytes.
- Choose the multipart threshold and part size as settings; document the defaults.

## Acceptance

- **Tests** against Garage:
  - slot → PUT through the presigned URL → complete;
  - the multipart path;
  - quota exceeded;
  - size mismatch rejected;
  - non-current epoch rejected;
  - site scoping;
  - `updated_since` pagination;
  - a presigned Range GET.
- `make seed` succeeds twice in a row on a fresh `make dev-up`.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
