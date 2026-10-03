# WP-11 · Data hierarchy, encrypted storage, seed

- **Status:** done-with-followups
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

**What exists** (`apps/api/src/ygg_api/`, migration `0005`)

- **`data/models.py`:** `patients`, `studies`, `series`, `assets` on the `EncryptedRow` mixin: client UUIDv7 `id`, `project_id`, `site_id`, `enc_meta` (an `entity-meta` small object), `epoch`, `key_mode` (`derived | sealed`), `sealed_key` (set exactly for `sealed`, a check constraint), `deleted_at` (tombstone), timestamps. Composite FKs `(project_id, site_id, parent_id) → parent(project_id, site_id, id)` keep each child in its parent's project and site; patients reference `sites(project_id, id)`. Indexes `(project_id, updated_at, id)` for bulk lists. Patients: `completion` (JSONB flags). Studies: `patient_id`, `ordinal`. Series: `study_id`, `modality` (manifest entry ID), `plugin` (pluginRef), `asset_count` and `total_bytes` (complete live assets), `deid_receipt` (plaintext JSONB, ≤16 KiB, format left to WP-17/18). Assets: `series_id`, `object_key` (`p/{project}/a/{asset}`), `size`, `sha256` (declared, never verified by the server), `chunk_size` (65536), `state` (`pending | complete`), `upload_id`.
- **`data/rows.py`:** `EncMeta` (`{enc, epoch, keyMode, sealedKey?}`; `.store(row, project)` checks the current epoch), `RowOut`, `scoped(model, access)` (project + site-scope filter; **use it for every query**), `get_visible`/`parent_of`/`existing` (idempotent creates: same ID and parent → 200 with the first row, else 409 `id-taken`), `page()` (opaque `(updated_at, id)` cursor; tombstones only with `updatedSince`).
- **`data/routes.py`:** `POST/GET …/patients|studies|series`, `GET/PATCH/DELETE …/{kind}/{id}`; `studies?patientId=`, `series?studyId=`. Deletes tombstone the whole subtree. Writes are `Writer = allowed(DATA_UPLOAD, lock=True)`, reads `Reader = allowed(DATA_READ)`. Audit actions `patient|study|series.create|update|delete`.
- **`data/assets.py`:** `POST …/assets` (batch ≤1000 slots → `{expiresAt, slots: [{id, upload: put{url} | multipart{partSize, parts[{number,url}]}}]}`; re-asking for a pending asset re-issues URLs, a new multipart upload if the last was aborted), `POST …/assets/{id}/complete` (ListParts + CompleteMultipartUpload, then HEAD; idempotent), `GET …/assets?seriesId=`, `GET/DELETE …/assets/{id}`, `POST …/assets/downloads` (`{ids}` → presigned GETs, `download_url_ttl_seconds`). `is_container_length(size)` rejects sizes no YGG1 container can have. Errors: 422 `invalid-size`, `duplicate-id`, `unknown-series`, `already-uploaded`, `size-mismatch` (object deleted / upload aborted, the asset stays `pending`), `unknown-asset`; 409 `upload-incomplete`, `quota-exceeded`, `stale-epoch`, `id-taken`. Audit `asset.upload`, `asset.delete`.
- **`projects/secrets.py`:** `GET …/secrets` (`data.read`), `PUT …/secrets/{name}` (`manifest.edit`, current epoch; 201 when new; audit `secret.update`). Table `project_secrets` (`ProjectSecret` in `projects/models.py`), value an `EncryptedText` whose ciphertext is the new small-object type `project-secret` (specs/ygg1 §4 registry).
- **Elsewhere:** `epochs.check_current(project, epoch)` is the one `stale-epoch` check (members, project texts, data, secrets). `Storage` gained `create_multipart_upload`, `presign_upload_part`, `complete_multipart_upload`, `abort_multipart_upload`, `is_no_such_upload`, and the `AppStorage` dependency. Settings `upload_multipart_threshold_bytes` (64 MiB), `upload_part_size_bytes` (16 MiB, 5 MiB–5 GiB; ×10,000 parts caps an asset), `download_url_ttl_seconds` (300). `projects.routes.create_shell()` is shared by the superadmin route and the new **`ygg-admin create-project --slug --title --admin-email`** (audited with no actor).
- **`scripts/`** (`@yggdrasil/scripts`, a new workspace package): `seed.ts` (`make seed`), `seed/client.ts` (openapi-fetch on the web app's `schema.d.ts`, Origin + access cookie, codes from Mailpit), `seed/synthetic.ts` (DICOM Part 10 CT phantom, 16 slices of 64×64; NIfTI-1 48×48×24 int16; 256×192 RGB PNG, no metadata) with Vitest checks, `seed/manifest.json` (modalities `ct`, `mri` → `ygg.volume@1`, `photo` → `ygg.image2d@1`).
- **The seed** starts its own API (:8190, relaxed sign-in limits) and worker on the dev database, then: accounts `ada@`, `bruno@`, `chiara@seed.example.org` and `superadmin@seed.example.org`; identity keys with recovery codes in `.seed/users.json` (written before the keys are stored); project `seed-demo` via `ygg-admin create-project`; genesis, epoch 1, Bruno admitted as admin (→ `active`), sites Modena and Bologna, Chiara as an annotator scoped to Bologna with `canUpload`; manifest v1; secret `deid-uid`; patient SEED-001 (Modena: CT DICOM series + NIfTI MR) and SEED-002 (Bologna: PNG, uploaded by Chiara). Every step checks server state first; data is created only while the project has no patients. Server logs go to `.seed/servers.log`.
- **Tests:** `tests/test_data.py` (17, against Garage): slot → PUT → complete → ranged GET; multipart (incomplete, re-issued URLs, complete, ranged GET); multipart with too many bytes aborted and redone; size mismatch; slot validation; quota at slot and completion and freed by deletion; downloads of pending/unknown assets; container lengths; `active` required; current epoch (also after a rotation); site scoping (writes, reads, lists, downloads, viewer); idempotent creates; `updatedSince` pagination with tombstones; subtree deletion; sealed rows; project secrets. `test_admin.py` covers `create-project`.
- **Docs:** spec §4 (study/series/asset site IDs, series modality entry and receipt, asset upload state, project secrets, and the per-row epoch, key mode and times), architecture §5 (list order, tombstones, re-sync margin) and §8 (upload flow, defaults, quotas, downloads, project-row lock), specs/ygg1 §4 (`project-secret`), CLAUDE.md (commands, `scripts/`). CI: `api` runs `make seed && make seed` after pytest; `web` and `api` trigger on `scripts/**`.

**Commands:** `make seed`; `uv run ygg-admin create-project --slug … --title … --admin-email …`; `pnpm --filter @yggdrasil/scripts test`.

**Verification:** `make check` green (pytest 585, Vitest 243 + 175 + 4 + 24 + 20). `make seed` twice on a fresh database (a new `ygg_seedcheck` database on the dev Postgres, migrated): the first run created everything (18 complete assets: CT 16 / 146,124 bytes, MR 1, photo 1), the second reported "data already present". Downloaded and decrypted with `@yggdrasil/crypto` as Ada (all 18 assets) and as Chiara (only the Bologna photo): pydicom reads the CT series (HU −1000…700), nibabel the NIfTI, Pillow the PNG.

**Decisions**

- **Rows repeat project and site** with composite FKs, so scoping is one indexed filter and no child can change site; patients cannot move between sites.
- **Out-of-scope rows answer 404**, as non-members do; a body naming an invisible parent answers 422 `unknown-<parent>`; creating a patient in another site answers 403 `site-scope`.
- **Every data write locks the project row** (simple and exact for epoch and quota checks, including completion's S3 calls). If per-project write throughput matters later, take a `FOR SHARE` lock for non-quota writes instead.
- **Completion is per asset** (consistent DB/S3 side effects, clear errors); slots are batched. Completion is idempotent and survives a multipart upload that was completed by an attempt that did not commit (ListParts `NoSuchUpload` → HEAD).
- **Quotas** count live assets (pending included at slot time); tombstoned assets stop counting although their objects stay until the purge.
- **Deleting needs `data.upload`** (as uploading); an uploader scoped to a site can only delete in their site.
- **Asset `enc_meta` is immutable** (it shares the content's key); patients, studies and series can re-encrypt theirs under the current epoch.
- **No revision for `enc_meta`:** specs/ygg1 binds revision 0 for `entity-meta`; updates are last-writer-wins.
- **Series store `modality` (manifest entry ID) and `plugin`** (spec §4 said "modality plugin ID"; tasks bind to entries, and one plugin serves several entries). The server does not check them against the manifest yet.
- **The seed** uses `ygg-admin create-project` because a seeded superadmin has no passkey (WP-05: shell creation needs a passkey session).

**Follow-ups**

- **WP-19:** decrypt lists with `deriveObjectKey(S_e, row.id)` (`entity-meta`) or open `sealedKey`; page with `next`; re-sync from `max(updatedAt) − 1 min`; drop `deletedAt` rows. Request downloads in batches and refresh them before `expiresAt`.
- **WP-21:** slots with `chunkSize: 65536 as const` (openapi-typescript makes defaulted members required); PUT parts of exactly `partSize`; complete each asset; on 422 `size-mismatch` ask for a slot again; the series receipt goes in `deidReceipt` at creation or by `PATCH …/series/{id}`.
- **WP-25:** check series `modality`/`plugin` against the manifest, and annotation targets against these tables (`scoped` + `deleted_at`).
- **WP-29:** processor-written rows use `keyMode: "sealed"` + `sealedKey`; processors need their own auth path to these routes (they are member routes now).
- **WP-32:** purge tombstones and their objects (and abort leftover multipart uploads); usage metadata can sum `assets.size` by project and `series.plugin`.
- **WP-17/18:** define the receipt format stored in `series.deid_receipt`; use the `deid-uid` project secret.

**Gotchas**

- The dev database must be migrated (`make migrate`) after pulling: the seed failed with 500s against a database still at `0004`.
- `.seed/users.json` holds the recovery codes that match the dev database; if it is lost, the seed refuses to continue for accounts that already have keys (reset the dev database).
- Node's type stripping rejects TS parameter properties; `scripts/tsconfig.json` sets `erasableSyntaxOnly`.
- `make seed` sends `Origin: http://localhost:5173` and runs its API with `YGG_WEB_ORIGINS` set to it, whatever `.env` says.
