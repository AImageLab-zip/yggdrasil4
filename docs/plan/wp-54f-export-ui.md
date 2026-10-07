# WP-54f · Export V: Export page, selection and grants, export list, link page; E2E and smoke

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (3b. Export)
- **Depends on:** WP-54e
- **Spec:** §2 (admins only), §12 (UI, guides), §14; `docs/architecture.md` §4.7, §5, §10, §12 (processor UI), §18

## Goal

A project admin exports from the app: registers the export worker the project trusts, chooses the subset, sees in plain words who decrypts and where the archive is stored, confirms, and can then close the browser; later they follow progress, copy the link, replace or revoke it. Anyone with the link downloads without signing in. Non-admins see nothing of it.

## Inputs from earlier WPs

- **WP-54b to WP-54e:** the member routes (`…/export-workers`, `…/exports`, inputs, start, cancel, link, revoke), `GET /v1/export-worker` (the bundled worker, if any), the public `/x/<token>` routes, `scripts/export.ts` (the reference for selection and grants), the small-object types `export-parameters` and `export-link`.
- **Web app:** the crypto worker's processor operations (`crypto/processors.ts`: `signLogRecord` with a `processor` record, `grantKeys` with the bound purpose and WP-49's scope checks, `sealJobParameters`), the processor register dialog (`processors/RegisterDialog.tsx`, WP-31 and WP-48: the descriptor file's bytes, the operator's public keys, the root as the setup value), the index (`data/`, decrypted patients, studies and series with the clinical-form search), annotation listing and payload opening (`annotate/`), the guide registry (`usePageGuide`, `guides/tours/`), the a11y route list (`e2e/a11y-routes.spec.ts`), the authz sweep.
- **Invariants:** strings through FormatJS; every page has a guide; autosave holds for local unsaved form text (the export form's options and licence text keep a device draft).

## Scope

- **Export workers** (on the Export page, admins only): register the hosting server's worker (one action, shown only when `GET /v1/export-worker` offers one) or an institution-run worker (descriptor file and public keys, as the processor dialog, with the root to configure); both sign the `processor` record in the crypto worker after showing what is signed. Registering the bundled worker shows the disclosure first. Token rotation, revocation and removal as for processors.
- **New export** (`/projects/$projectId/export`, admins with `data.export` only; others get the app's not-found page and no navigation entry):
  - selection: patients, studies, series and assets by the index's filters (site, modality, clinical fields, completion) and explicit choice in a tree; annotation tasks and labels; optionally statuses (default: all; "accepted only" one click); live counts and an estimated size from the rows' ciphertext sizes;
  - options: formats (from the worker's descriptor), destination (from the worker's descriptor), expiry 1–30 days (default 7), licence and card text, pseudonym codes or IDs as folder names;
  - **the disclosure**, always shown before Confirm, in plain words: who decrypts ("The hosting server's export worker decrypts this export. The operator of this server can see the exported data while it is packaged." or "Export worker <name>, run by your institution, decrypts this export. This server never holds its keys.") and where the archive is stored ("Stored unencrypted on this server until <date>. Anyone with the link, the server's operator and anyone with access to its storage can read it until then." or "Stored on the export worker's own storage. This server keeps no copy."); Confirm names the counts;
  - on Confirm: the crypto worker grants each selected object's key (only rows the verified index holds; labels filtered from opened payloads), seals the parameters and the link token, and the page posts the draft, the inputs in batches with progress, the link and start; an interrupted creation resumes or deletes the draft. After start the page says the export continues without the browser.
- **Exports list** (same page): status, progress (objects and bytes), size, parts, expiry date, downloads count, who started it, the destination and decrypting worker; actions Copy link (opens the sealed copy in the crypto worker), Replace link, Revoke (confirmation: the link stops and the files are deleted), Cancel while running; polled while unfinished.
- **Link page** (`/x/<token>` or the index answer of WP-54c, as WP-54c chose): works signed out; shows size, parts, SHA-256s, expiry, and **the curl command to copy** (owner decision on WP-54c): for one part `curl -L -C - -o export.zip '<link>'`, for several `curl -L --remote-name-all $(curl -fsS '<link>?format=txt')` (the URL list, `specs/export/api-v1.md` §6); expired, revoked and unknown links say so plainly. The exports list's Copy link may offer the same command.
- **Superadmin console:** nothing for exports: there is no export quota (owner decision on WP-54c: archives count against the storage quota, whose meter includes them). The New export page's estimated size may warn when it would pass the project's remaining storage quota.
- **Guide:** a tour of the Export page; tours point at `data-guide` anchors.
- **Docs:** arch §10, §18 for what was built.

## Out of scope

Tables, NIfTI labelmaps and the full card (WP-54g). Phase 2 exporter plugins.

## Acceptance

- **E2E** (`apps/web/e2e/export.spec.ts`, with the E2E stack running an export worker the way `processors.spec.ts` runs `ygg-processor`):
  - an admin selects 2 of 4 patients, one task and one label, accepted only, and starts an export; the page is closed and the admin signs out; the export becomes ready; the downloaded archive (fetched signed out through the copied link) contains exactly the selected originals and annotations and the dataset card;
  - the disclosure for the bundled worker is shown before Confirm and the project's audit view lists `export.operator-visible` for that export; with an institution-run worker the other wording is shown and no such event exists;
  - an annotator and a viewer see no Export entry, `/projects/$id/export` shows not-found for them, and their API calls are refused;
  - Revoke: the link page then says the link was revoked and the parts are gone from storage (checked through the test helpers, under `exports/{project}/{export}/` of `ygg-dev`, which other databases share: never list or clean the whole bucket); an expired export (clock moved through the test hook or a 1-day export with the sweep run at a later time) says expired;
  - no Blob, File or object URL holds plaintext during creation (the golden path's instrumentation).
- `a11y-routes.spec.ts` covers the Export page and the link page; `tours.test.ts` passes; the authz sweep is green.
- **Smoke:** `apps/web/e2e-prod/export.spec.ts` on `make smoke` with the bundled worker: an admin exports a small selection through the UI, the link downloads signed out from `/x/<token>` with the storage host's inert headers (and with curl through `?format=txt`), and revoking stops it.
- `make check`, `make e2e` and `make smoke` are green; FormatJS catalogs have no missing or stale IDs.

## Handoff notes

*Written by the session that executes this WP.*
