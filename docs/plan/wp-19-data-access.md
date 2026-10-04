# WP-19 · Data access layer

- **Status:** done-with-followups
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

**What exists**

- **`specs/data/entity-meta-v1`** (`urn:ygg:schema:data:entity-meta:1`, types `EntityMeta` = `PatientMeta | StudyMeta | SeriesMeta | AssetMeta`, discriminated by `kind`): patient `pseudonym` and `form` (field ID → body of the field's type); study `timepoint`, `date` (shifted, `YYYY-MM-DD`), `label`, `description`; series `sequence`, `description`, `header` (de-identified attributes by keyword: scalars or arrays of them) and `geometry` (`VolumeGeometry`); asset `format`, `mediaType`, `dicom` (`sopInstanceUid`, `instanceNumber`, `frames`, `rows`, `columns`, `imagePositionPatient`, `imageOrientationPatient`, `pixelSpacing`) and `image` (`width`, `height`, EXIF `orientation`). 9 valid and 19 invalid fixtures, run by both suites. Changelog in `specs/README.md` (Unreleased).
- **Date shift:** `patientDateShift(uidKey, patientId)` in `@yggdrasil/deid` (`dates.ts`): HMAC-SHA256 of `date-shift:<patient ID>` under the `deid-uid` key (`importUidKey`), 1–3652 days back. Not stored anywhere (architecture §3).
- **`@yggdrasil/crypto` `device.ts`:** `sealUnderDeviceKey` / `openUnderDeviceKey` (AES-GCM, `u8(1) ‖ iv ‖ ct`, small-object AAD); device slots now use them (vectors unchanged). specs/ygg1 §10.3 (index cache) and the `index-cache` type.
- **Worker** (`apps/web/src/crypto/`): `data.ts` (`openRows`, `assetHeader`, `decryptChunks`, types `EncryptedRow`, `ObjectKeyRef`, `OpenedRow`, `RowKind`); `indexCache.ts` (IndexedDB `ygg-index`, key `[userId, projectId]`). `service.ts` gained `openRows(projectId, kind, rows)` (API-shaped rows with base64; per-row `{id, meta}` or `{id, error}` with `authentication-failed`, `malformed`, `no-epoch-key`, `invalid-meta`), `decryptChunks(projectId, asset, header, first, sealed)` (transferred), `saveIndex`/`loadIndex`/`dropIndex` (trusted devices only; `forgetDevice` deletes the entries). Object keys: derived, or `sealed` opened with HPKE (`object-key`, ID, epoch).
- **Page** (`apps/web/src/data/`):
  - `projectIndex.ts`: `ProjectIndex` (maps `patients`, `studies`, `series`, `unreadable`; `studiesOf`, `seriesOf`, `searchPatients({text, siteId, form})` with `FormFilter` predicates; `since(kind)` = newest `updatedAt` − 1 min; `holds`, `apply` with tombstones; `clone`, `serialize`, `deserialize`).
  - `sync.ts`: `syncIndex(projectId, index)` (pages of 1000, rows already held are skipped, one worker call per page) and `projectIndexQuery(projectId)` (under `KEYED`; continues from the previous index or the cache, syncs a copy, saves the cache when something changed; `structuralSharing: false`, `staleTime` 30 s).
  - `assets.ts`: `AssetLoader` / `assetLoader(projectId)` (`read(asset, start?, end?)` → a fresh `Uint8Array<ArrayBuffer>`; options `cacheBytes` 256 MiB, `concurrency` 6, `runChunks` 64, `renewBeforeMs` 30 s; a 403 renews the URL once), `assetGeometry`, `chunkRange`, and `seriesAssetsQuery(projectId, seriesId)` (complete assets with decrypted `AssetMeta`, plus unreadable ones).
  - `crypto/keys.ts`: `onLock(listener)`; the loaders clear their chunk caches through it.
- **Seed:** writes `entity-meta-v1`, validated before sealing (`scripts` depends on `@yggdrasil/specs`); the manifest has a clinical form (`sex` single choice, `age` number), SEED-001 is female 54 and SEED-002 male 61; CT and MR series carry their geometry, CT instances their positions.
- **E2E:** `e2e/api.sh` takes the web origin and adds it to the shared bucket's CORS next to the dev origin (`storage-bootstrap`), so the browser can read Garage at :5180. `projects.spec.ts` gained three serial tests (seeded sign-ins stay in one file).

**Verification**

- `make check` green (pytest 646; Vitest web 76, crypto 178, deid 89, specs 300, …). `make gen`: no drift.
- **Performance** (`src/crypto/data.test.ts`): 100k rows (20k patients, 30k studies, 50k series) sealed, then decrypted in pages of 1000 through the worker RPC over a `MessageChannel`, validated and indexed in **about 1.0 s** (node; limit 5 s), with a search afterwards.
- **Network assertion** (`e2e/projects.spec.ts`, real API and Garage): reading 100 bytes of chunk 1 of the seed's NIfTI asset requested exactly `bytes=0-36` and `bytes=65589-<size−1>`; re-reading cached bytes requested nothing; chunk 0 then requested only `bytes=37-65588`. The plaintext matches `niftiVolume()`.
- **Seed decryption:** Ada's index has SEED-001 (Modena) and SEED-002 (Bologna), 2 studies, 3 series and 18 assets, none unreadable, every document valid against `entity-meta-v1` (checked again in Node); Chiara's has only SEED-002, the photo series and its asset, whose bytes equal `photoPng()`.
- `make seed && make seed` on a fresh database (`ygg_wp19` on the dev Postgres): created everything, then "data already present".
- `make e2e`: 32/32; `CI=1 playwright test --repeat-each 2 --retries 0`: 63/63.

**Decisions and deviations**

- **The date shift is derived, not stored** (the WP left the choice open): a per-patient HMAC under the `deid-uid` secret gives every uploader the same shift with no storage, and a processor granted a patient's metadata never sees it. This replaces WP-17's follow-up "store the first file's `dateShiftDays` encrypted with the patient".
- **The page fetches, the worker decrypts** (architecture §4.7 lists chunks among what the page fetches): presigned URLs, Range reads, the concurrency cap and the LRU are on the page; header checks and chunk authentication are in the worker. The LRU holds plaintext in page memory only and is cleared on lock.
- **Geometry from the row, authority from the header:** the page computes chunk spans from `size` and `chunkSize`, so the first read fetches the 37-byte header and the chunks in parallel; the worker refuses chunks that do not match the header, and a header that does not match the row's epoch or key mode.
- **Assets are not indexed:** the index covers what search needs (patients, studies, series); a series' assets come with `seriesAssetsQuery`. Indexing every DICOM instance project-wide would multiply the rows by hundreds.
- **Index cache under the device key** (as architecture §5 says): a new small-object type `index-cache` as AES-GCM AAD (specs/ygg1 §10.3), shared code with device slots. Untrusted devices keep nothing.
- **Rows that fail** (tampering, wrong key, invalid document) are reported per row (`unreadable`) and never block the rest of the index.

**Follow-ups**

- **WP-20:** the worklist reads `projectIndexQuery` (`searchPatients`, `studiesOf`, `seriesOf`); show `unreadable` rows; pick a refetch policy (now `staleTime` 30 s, refetch on focus). Clinical-form filters are predicates: field plugins may provide matchers.
- **WP-21:** write `entity-meta-v1` (validate first; `sealSmall` with type `entity-meta` and the row ID seals it under the current epoch); derive the patient's date shift with `patientDateShift`; put the image `orientation` (WP-18) in `AssetMeta.image` and the DICOM placement fields in `AssetMeta.dicom`; the series `header` and `geometry` from ingest.
- **WP-23:** the `ygg:` loader reads through `assetLoader(projectId).read(asset)` (an ArrayBuffer per instance); sort a series by `dicom.imagePositionPatient` from `seriesAssetsQuery` without downloading; delete `apps/web/spike/` (its `EncryptedReader` is superseded).
- **Index cache:** a project the member left keeps its sealed entry until the device is forgotten (it cannot be opened without the project's verified log, but call `dropIndex` when a project answers 404). The whole index is re-serialized after each changing sync; make it incremental if projects outgrow ~100k rows.

**Gotchas**

- **Reset local databases seeded before this WP:** their metadata is not `entity-meta-v1` and every row reads as `invalid-meta`. For the dev database, drop it and `.seed/` together, then `make dev-up && make seed`; for E2E, drop `ygg_e2e` and `.seed/e2e` together. CI starts fresh.
- Calling a query's `queryFn` directly (as E2E helpers do) skips its `retry`: `projectKeysQuery` relies on one retry for `log-stale` while other clients move the log.
- Range reads from the browser need the page's origin in the bucket CORS (`ygg-admin storage-bootstrap` with `YGG_WEB_ORIGINS`).
