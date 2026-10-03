# WP-19 · Data access layer

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-11, WP-14 (read the WP-12 findings first)
- **Spec:** §4 (consequences of encrypting content), §5 (range reads); `docs/architecture.md` §4.7, §5

## Goal

The client data layer that every viewer, uploader and task panel uses:

1. the public schema of decrypted entity metadata;
2. a decrypting loader that fetches only the chunks it needs;
3. the encrypted project index, searched locally.

(G1 moved the worklist tree to WP-20 and added the metadata schema, which uploaders, viewers and processors all need.)

## Inputs from earlier WPs

- Rows (WP-11): `GET …/patients|studies|series|assets` page in `(updated_at, id)` order with an opaque `next` cursor; with `updatedSince` they include tombstones (`deletedAt`). Re-sync from `max(updatedAt) − 1 min` and deduplicate by ID. `enc_meta` is `{enc, epoch, keyMode, sealedKey?}`: an `entity-meta` small object under `deriveObjectKey(S_e, row.id)`, or under a key opened from `sealedKey`.
- Downloads (WP-11): `POST …/assets/downloads` with `{ids}` returns presigned GETs valid for 300 s; request in batches and refresh before `expiresAt`. Asset containers start with a 37-byte header; chunk spans come from `chunkSpan` (WP-02).
- The spike's `EncryptedReader` (`apps/web/spike/ygg-loader.ts`) already coalesces chunk ranges; move it into the crypto worker (WP-12 follow-up). The worker never calls the API; the page fetches and hands bytes over (WP-08).
- WP-14 provides the epoch keys and object-key operations in the worker.
- The seed (`scripts/seed.ts`) writes ad hoc metadata: patients `{pseudonym, sex, age}`, assets `{mimeType, instanceNumber?}`.

## Scope

- **Entity metadata contract:** a new schema `specs/data/entity-meta-v1` for the plaintext of `enc_meta`, one variant per kind:
  - patient: pseudonym, clinical form values (keyed by field ID, each a body of the field's type), and whatever WP-17's date shift needs (decide whether the shift lives here, where any processor granted the patient sees it, or in a separate object);
  - study: timepoint ID, shifted date, label, description;
  - series: sequence ID, description, acquisition parameters, the de-identified header summary;
  - asset: format ID (from the modality descriptor), media type, and per-format structure (for DICOM: instance number and the geometry fields needed to sort a series without downloading it).
  - An addition to specs v1 (a minor release, changelog in `specs/README.md`), with fixtures in both suites. Update the seed to write it.
- **Decrypting loader** (in the crypto worker):
  - batch presigned-URL requests, refreshed before expiry;
  - HTTP Range reads aligned to the header and chunks, with a concurrency cap;
  - decryption into ArrayBuffers, transferred to the caller;
  - a bounded LRU memory cache.
  - No Blobs and no object URLs.
- **Index:**
  - bulk-fetch entity rows with `updatedSince` and tombstones;
  - derive keys and decrypt in the worker;
  - normalize into an in-memory store with search and filter (pseudonym, clinical form fields);
  - an encrypted IndexedDB cache using the device key (or none on an untrusted device).

## Out of scope

- The worklist tree and the workspace layout (WP-20).
- Viewers (WP-23, WP-24).

## Acceptance

- A performance test decrypts and indexes 100k synthetic rows in under 5 s on CI hardware. If not, record the measured numbers and a plan.
- A network assertion shows that reading chunk *k* fetches only the bytes it needs.
- The seed project's rows decrypt into valid `entity-meta-v1` documents for Ada (both sites) and Chiara (Bologna only).
- `make check` is green, and `make seed && make seed` still passes on a fresh database.

## Handoff notes

_To be written by the session that executes this WP._
