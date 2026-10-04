# WP-21 · Upload orchestrator

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-11, WP-13b, WP-19
- **Spec:** §4 ("patient identity never enters the platform"), §7 (upload steps 1, 6 and 7); `docs/architecture.md` §4.7, §8

## Goal

The format-independent upload flow: select files, assign pseudonyms, fill clinical forms, then encrypt and upload in parallel. Format specifics plug in through modality ingest (WP-22). (G1 replaced the dependency on WP-16 with WP-19: the flow reads the manifest, which templates and the seed already provide, and writes `entity-meta-v1`.)

## Inputs from earlier WPs

- Upload API (WP-11): create patients, studies and series with client UUIDv7 IDs and `encMeta` at the current epoch (creates are idempotent: same ID and parent → 200); `POST …/assets` takes up to 1000 slots and returns a presigned PUT, or from 64 MiB a multipart upload with `partSize` and part URLs; asking again re-issues URLs; `POST …/assets/{id}/complete` per asset. Send `chunkSize: 65536`; PUT parts of exactly `partSize`; on 422 `size-mismatch` ask for a slot again. Errors: `quota-exceeded`, `stale-epoch` (re-derive under the new epoch), `upload-incomplete`.
- The slot size is the container length `37 + L + 16·n` (`containerLength`); `encryptAsset` streams chunks and holds one at a time (WP-02).
- The series receipt goes in `deidReceipt` at creation or by `PATCH …/series/{id}`; the API validates it against `specs/deid/receipt-v1` (WP-17).
- Writers need `data.upload` (admins, and annotators with `canUpload`), scoped to their site; projects must be `active`.
- WP-19: `entity-meta-v1`, the index (to match re-uploads to existing patients) and the worker's object-key operations. WP-13b: `FieldRenderer` for clinical forms.

## Scope

- **Upload page** generated from the manifest:
  - drag and drop, a file picker and a folder picker;
  - site choice for admins (uploaders are fixed to their site);
  - a progress view with per-series status.
- **Worker pool** for parse, de-identification and encryption; streaming with bounded memory.
- **Pseudonyms:**
  - assignment UI;
  - a **local mapping file** (real ID → pseudonym) that the user can download, and import on later uploads so re-uploads match existing patients. It never leaves the device.
- **Clinical forms:** entry with `FieldRenderer`, stored in the patient's `enc_meta`. Forms-only patients work without files.
- **Encrypted upload:** parallel, with retry and backoff, multipart for large assets. Completion stores the de-identification receipts on each series. Cancellation is clean.
- **Reusable upload client** (`slot → PUT or parts → complete`) that WP-28 uses for labelmaps.
- **Ingest seam:** a stub modality ingest for tests; WP-22 provides the real ones.

## Out of scope

Format parsing, grouping, the review screen (WP-22). Triggering processors on upload (WP-31).

## Acceptance

- E2E: upload fixture files through the stub ingest, end to end against Garage, including one multipart asset (lower the threshold through settings in the E2E env).
- An interrupted upload retries or resumes without duplicates.
- A network assertion proves the mapping file content never leaves the browser.
- `make check` is green.

## Handoff notes

**What exists**

- **`@yggdrasil/crypto`** (`asset.ts`): `newAssetHeader(keyMode, epoch, length)` (fresh nonce prefix), `encryptChunk(key, id, header, index, plaintext)` (the public counterpart of `decryptChunk`; the same header gives the same bytes) and `containerDigest(key, id, header, plaintext)` (SHA-256 of the container, one sealed chunk at a time, through `@noble/hashes`, now a catalog dependency: libsodium's standard build has no streaming SHA-256 at runtime).
- **`@yggdrasil/plugin-api`**:
  - `@yggdrasil/plugin-api/rpc`: the typed worker RPC, moved from `apps/web/src/crypto/rpc.ts` (same API) so plugins' ingest workers can use it.
  - The ingest seam (`modality.ts`, `ingest.ts`): `IngestPipeline` = `open(files)`, `scan(entries)` → `ScanResult` (`ScannedSeries[]`, rejected files with a code), `describe(series, context)` → `DescribedSeries` (de-identified study fields, `SeriesMeta`, receipt), `prepare(series, index, context)` → `PreparedAsset` (plaintext buffer, transferred, and `AssetMeta`). `IngestContext` = entry, `deid-uid` secret, the patient's date shift (negative days, added), pseudonym. `serveIngest(pipeline)` in the worker, `ingestClient(worker)` on the page. `IngestedSeries` is gone. Recorded in `docs/architecture.md` §3.
- **`@yggdrasil/ui`**: `DropZone` (React Aria drop zone; `onFiles` gets dropped files with folders walked by `droppedFiles`), in the gallery.
- **Crypto worker** (`crypto/data.ts`, `service.ts`): `sealAsset(projectId, assetId, plaintext)` → header, size, SHA-256 and the plaintext back (transferred), under the current epoch with a derived key; `encryptChunks(projectId, ref, header, first, plaintext)` → sealed chunks (transferred). Architecture §4.7.
- **`apps/web/src/upload/`**:
  - `client.ts`: the reusable upload client `uploadAssets(projectId, sources, {signal, concurrency, onProgress, parts})`; an `UploadSource` is a slot (`Schemas["AssetIn"]`) plus `read(start, end)`. `retry.ts`: `withRetry`, `TransferError`, `isTransient`, `isAbort`. Policy in architecture §8.
  - `sealing.ts`: `sealMeta(projectId, id, meta)` (validates `entity-meta-v1`, seals in the worker) and `sealAssetSource(projectId, seriesId, plaintext, meta)` (a new asset as an `UploadSource`), over `containerReader`.
  - `ingest.ts`: `IngestHost` routes files by accept rules (limited to the entries' formats; ≤64 KiB probed), pools up to four workers per plugin, scans, describes, prepares, disposes.
  - `plan.ts`: `PlanPatient`/`PlanStudy`/`PlanSeries`, `planFromScan` (keeps edits across rescans), `addedPatient` (forms only), `applyMapping`, `mergeMapping`, `existingPatient` (by pseudonym in the index), `effectiveForm`, `planProblems` (`empty`, `pseudonym-missing`, `pseudonym-duplicate`, `pseudonym-other-site`, `form`).
  - `mapping.ts`: CSV `real_id,pseudonym` (`parseMapping` with `MappingError` codes `header`, `columns`, `quote`, `empty`, `conflict`; `serializeMapping`; `downloadMapping` through a `data:` URL).
  - `run.ts`: `runUpload(plan, run, deps, events, signal)` and `UploadRun` (row IDs by plan key, rows written, complete assets, each series' batch in flight, stored parts).
  - `PatientCard.tsx`, `ProgressView.tsx`; `stub/` (stub format, `createStubIngest`, `withStubIngest`, worker).
- **`apps/web/src/projects/deidSecret.ts`**: `deidSecret`, `ensureDeidSecret`; the wizard's `publish` creates the secret first (architecture §3).
- **Page** `/projects/$projectId/upload` (`pages/Upload.tsx`), linked from the project page as "Upload data" (`project-upload`) for active projects with a manifest and `data.upload`. Admins pick the site (preselected when there is one); site-scoped uploaders see theirs.
- **Guide anchors:** `upload`, `upload-site`, `upload-drop`, `upload-choose-files`, `upload-choose-folder`, `upload-no-ingest`, `upload-scan`, `upload-unrecognized`, `upload-rejected`, `upload-import-mapping`, `upload-download-mapping`, `upload-notice`, `upload-patient`, `upload-real-id`, `upload-pseudonym`, `upload-patient-match`, `upload-patient-series`, `upload-form`, `upload-remove-patient`, `upload-add-patient`, `upload-start`, `upload-cancel`, `upload-resume`, `upload-status` (`data-phase`), `upload-progress`, `upload-progress-patient`, `upload-progress-series` (`data-state`), `upload-progress-form`, `upload-workspace`, `upload-more`.
- **E2E:** `e2e/upload.spec.ts`; `FreshProject.createActive(label, manifest, sites)` and `admit(account, role)` (`e2e/fresh.ts`); the suite's API runs with a 6 MiB multipart threshold and 5 MiB parts (`e2e/env.ts`) and its web server with `VITE_YGG_STUB_INGEST=1`.

**Verification**

- `make check` green (pytest 646; Vitest web 97, crypto 181, ui 39, plugin-api 29, deid 89, specs 300, …). `make gen`: no drift. `vite build` succeeds.
- Unit tests: chunk-by-chunk sealing equals the streamed container, re-sealing is deterministic, `containerDigest` matches (`packages/crypto/tests/stream.test.ts`); the worker's `sealAsset`/`encryptChunks` round-trip with `decryptChunks`, the declared size and SHA-256 hold, empty assets, refusals (`crypto/data.test.ts`); `containerReader` reproduces every range including multipart boundaries (`upload/sealing.test.ts`); mapping CSV round trip and refusals, plan grouping, mapping merge and problems, retry policy and abort, stub ingest; `DropZone` folder walking and axe.
- **E2E** (`e2e/upload.spec.ts`, real API, worker and Garage): an admin of a fresh active project picks six files (five stub files of two patients and three series, plus a text file reported as not recognized); an upload attempt marks missing pseudonyms; the imported mapping file fills MRN-1's, MRN-2's is typed, a forms-only patient is added with a clinical form. The first whole-object PUT is aborted once (retried); part 3 of the 12 MiB asset (3 parts of 5 MiB) fails until its series is reported failed while the others finish; Resume, then Cancel while part 3 is held, stops cleanly; Resume again completes, with parts 1 and 2 sent exactly once. The downloaded mapping file holds the four expected lines. **Network assertion:** no URL or body of any request (PUT bodies included, more than 12 MiB checked) contains a real ID, the mapping file's header, the stub header, the payload marker, a pseudonym or the series description. On the server: 3 patients, 2 studies (dates shifted into the past), 3 series with valid receipts, 5 complete assets and nothing pending or deleted; every document is valid `entity-meta-v1`; the multipart asset decrypts to its payload. The workspace lists the three pseudonyms. axe on the page in its three states.
- `make e2e`: 35/35. `CI=1 playwright test e2e/upload.spec.ts --repeat-each 3 --retries 0`: 4/4 (with the seed setup).

**Decisions and deviations**

- **Two-phase ingest:** de-identification writes the pseudonym and the patient's date shift (derived from the patient's row ID), so it runs after the uploader assigned pseudonyms (spec §7 lists pseudonyms after the review; the review screen of WP-22 goes between `scan` and the upload and may call `describe`/`prepare` for its report).
- **Encryption stays in the crypto worker and the container is never held whole.** The slot needs the ciphertext's size and SHA-256 before any byte is sent, so the worker seals the asset once to hash it, and the client seals each range again when it sends it: a second encryption pass in exchange for memory bounded by the parts in flight, and retries that reproduce the same bytes.
- **Resume lasts as long as the page:** a batch's sealed sources (same IDs, headers and plaintext) are kept until complete, so a resumed upload re-sends the same bytes and skips stored parts; nothing is ever sealed twice under one nonce prefix with different plaintext. After a reload the files must be chosen again, and their series are new rows (patients match by pseudonym).
- **The mapping file** is CSV, imported with a picker and saved through a `data:` URL (architecture §4.7). It merges the imported lines and this upload's patients.
- **The `deid-uid` secret** was created only by the seed and E2E fixtures; the web app now creates it at publication, or at an admin's first upload for older projects. The API's `PUT` replaces, so two admins creating it at once would leave the last one's; it happens once, before data exists.
- **Rows:** a study's metadata comes from the first of its series to be described; new studies' ordinals continue after the patient's existing ones; an existing patient's metadata is rewritten (`PATCH`) only when the uploader edited its form. Timepoints stay unset (WP-22 assigns them).
- **Sizes:** two series at a time, batches of ≤32 assets or 64 MiB of plaintext, four PUTs in flight, ≤4 ingest workers per plugin.
- **The stub ingest** replaces the built-ins' accept rules and ingest only in builds with `VITE_YGG_STUB_INGEST=1` (the E2E web server); a production build contains none of it (checked: no `YGG-STUB` in `dist/`), and the upload chunk does not pull in dcmjs.

**Follow-ups**

- **WP-22:** give `ygg.volume@1` and `ygg.image2d@1` accept rules and ingest workers (`serveIngest`), then drop the stub override in `apps/web/src/plugins.ts` or keep it only for the transfer tests; add the review screen between scanning and uploading, timepoint (a `PlanStudy` field) and sequence assignment, `requiredSeries` and `completion` flags; refine the seam where real formats need it (for example a scan progress callback). Consider matching re-uploaded series by remapped UIDs to avoid new series after a reload.
- **WP-25/WP-28:** labelmaps upload with `sealAssetSource` + `uploadAssets`; the slot type gains the role column of WP-25 through the regenerated `Schemas["AssetIn"]`.
- **WP-31:** on-upload processor triggers run after `runUpload` resolves.
- **API (later):** a create-only variant of `PUT …/secrets/{name}` would remove the `deid-uid` race.

**Gotchas**

- `patientDateShift` returns a **negative** number of days, which is added.
- React Aria `NumberField` commits on blur, so its change can arrive together with another field's: `PatientCard` passes functional updates (`onChange(update)`), never a patient built from its props.
- Playwright: React Aria radios are clicked by their label text; `NumberField`s are `textbox`es.
- The E2E network assertion reads every request's `postDataBuffer()`; storage PUT bodies are included (the test checks their total size).
