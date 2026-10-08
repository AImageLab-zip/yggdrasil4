# WP-54f · Export V: Export page, selection and grants, export list, link page; E2E and smoke

- **Status:** done-with-followups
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

**What exists**

- **Web** (`apps/web/src/export/`):
  - `api.ts`: queries (`exportWorkersQuery`, `bundledWorkerQuery`, `exportsQuery` polled every 3 s while one is unfinished, `workerCheckQuery`, `linkQuery`, `exportErrorQuery`), registration (`registerWorker`, `bundledRegistration`, `recordPreview`, `checkWorker`: the served export-worker descriptor checked against the signed record), tokens, revocation, links (`newLinkToken`, `setLink`, `openLink`), revoke and cancel.
  - `selection.ts` (pure): filters, the tree, choose and un-choose, `resolve`, `countOf`.
  - `inputs.ts`: `collectInputs` (rows listed and verified in the worker against the index's parents, assets per verified series, annotations by task, status and label from opened payloads, derived assets only when the payload names them) and `matchAnnotations` (also the live count).
  - `create.ts`: `createExport` (parameters checked against `parameters-v1`, sealed, draft, grants in batches of 1,000, inputs ≤ 10,000 per request, link, start) and `resumeExport` (skips the inputs the draft holds).
  - `form.ts`: the form state and its device draft (`formDraftId`, `useFormAutosave`), `parametersOf`, `choiceOf`.
  - Components: `WorkersPanel.tsx`, `NewExport.tsx` (with `Disclosure`), `ExportsList.tsx`, `LinkFields.tsx` (link and curl command, shared with the link page).
- **Pages:** `pages/Export.tsx` (`/projects/$projectId/export`, not found without `data.export`; the Project page's "Export" entry for admins) and `pages/Download.tsx` (`/download`, signed out). `shell/RouteStates.tsx` gains `NotFoundInLayout` (the not-found page inside the layout's `main`). Tours `export.json`, `download.json`, and a Project-tour step for the entry.
- **Crypto worker:** `sealExportParameters(projectId, workerId, plaintext)` (an `export-parameters` object under a derived key, granted to the export worker's registered key bound to the root; refused unless the registration's entry is `export` and access per-job).
- **API:** `GET /x/{token}` answers a browser's navigation (`Accept` with `text/html`, no `format`) with 303 to `/download#<token>`; the ready email links `/projects/{id}/export`. Contract note in `specs/export/api-v1.md` §6 (Unreleased).
- **Tests:** `src/export/export.test.ts` (selection, labels, matching, parameters, draft, curl), `src/crypto/processors.test.ts` (export parameters), `apps/api/tests/test_export_links.py` (the browser redirect); `e2e/export.spec.ts` (two tests, below), `e2e-prod/export.spec.ts` (smoke); `e2e/fresh.ts` gains `uploadAsset` (a real YGG1 container) and `review`; the E2E stack runs `ygg-export-worker bundled` (playwright.config.ts, state in `.seed/e2e/export-worker`, the token read from `deploy/dev.env`). `a11y-routes.spec.ts` lists both routes.

**Verification** (this session)

- `make check`: green (pytest 1244 passed, 7 skipped; web 387 with the messages check and `tours.test.ts`; specs, crypto, SDK, lint, typecheck).
- `make gen`: the OpenAPI document and `schema.d.ts` regenerated (the link route's description) and committed; no other drift.
- `make e2e` on a fresh `ygg_e2e`: 109 passed, 2 skipped (opt-in). `export.spec.ts`: an admin registers the bundled worker (disclosure first, then what is signed), chooses 2 of 4 patients, task Lesion with label Tumour only, accepted only (counts "2 patients · 2 studies · 2 series · 2 images · 2 annotations", axe in both themes), reads the bundled disclosure, confirms ("Export 2 patients, …"), no Blob/File/object URL leak, signs out and closes the page; the export becomes ready; a new session copies the link (curl command `-o export.zip`); signed out, `/x/<token>` opens `/download#<token>` (part, SHA-256 matching the downloaded bytes, axe); the zip (`zipfile.testzip`) holds only the two patients' `data/` folders, their originals byte for byte, exactly the two accepted tumour annotations, the dataset card (title, attribution) and the manifest; an institution-run worker registered from the shipped descriptor file and `ygg-processor public-keys` shows `YGG_EXPORT_WORKER_*` settings once, the institution wording and the worker-storage wording, and its export (cancelled) has no `export.operator-visible` (the chain has exactly one, for the bundled export, and the audit tab shows it); Revoke → the link page says revoked and `exports/{project}/{export}/` is empty; an export whose expiry was moved into the past (SQL) says expired; an unknown token says so. Second test: an annotator and a viewer get 403 on the export routes, no Export entry, and "Page not found" on the page.
- `make smoke`: green (20 passed, `e2e-prod/export.spec.ts` included: the bundled worker registered and an export started through the UI, the link opening `/download#<token>` on the app host, its part link 303 to the storage host answering `application/octet-stream`, `attachment` and the sandbox CSP, curl through `?format=txt` saving `export-<id>-part-0001.zip` identical to it and a valid zip, then Revoke: the part link 410 and the page saying revoked; no CSP violation), with WP-54e's scripted three-part and one-part curl exports.

**Deviations and decisions**

- **Link page at `/download#<token>`**, not `/x/<token>`: Caddy routes `/x/*` to the API, which renders no user-facing text. The API redirects a browser's navigation there (relative, so on the app's host) with the token in the fragment, which no request or log carries; curl and other `Accept: */*` clients keep the download or the index. A single-part link opened in a browser therefore shows the page rather than downloading at once; the part link downloads.
- **Assets are chosen per series**, not one by one: the index holds no assets, and listing every series' assets for a tree would cost a request per series. A chosen series takes all its complete source assets.
- **The quota "warning" is a statement** that the archive counts against the storage quota: members have no usage figure to compare the estimate with (the console has it). Follow-up if wanted: a usage field on the project for admins.
- **Labels are read from any `label` string in the decrypted body** (boxes, points, polygons, labelmap segments), for tasks whose config lists labels; masks are not filtered inside (WP-54g).
- **Clinical-field filter** is one field and "contains" on its value as text; the worklist's own form filters come with WP-73.
- **Form autosave** keeps the whole form, the choice included, on this device only (a draft per project and browser); nothing is editable until the draft is read, so a late read never overwrites an edit.
- **No new API operation**, so the authz sweep is unchanged.

**Follow-ups**

- WP-54g: tables, labelmaps restricted to labels, project texts as inputs (the protocol travels in the parameters until then), the full card; its descriptor change means registrations must be made again (the list then shows a descriptor mismatch).
- A draft row shows "Interrupted" with Delete while another tab is still creating it; the list could tell drafts this browser is filling apart.
- Large projects: the grants list every patient, study and series row of the project once (pages of 1,000) and each chosen series' assets; a project of hundreds of thousands of series would want listings by ID.

**Gotchas**

- React Aria checkboxes in E2E: click the label text (the visual box intercepts the hidden input); tree rows select by clicking their text.
- The form draft lives in the browser's IndexedDB: a test that signs in in a new context starts from an empty form.
- `e2e/env.ts` reads `YGG_EXPORT_WORKER_TOKEN` from `deploy/dev.env` for the suite's export worker.

### Owner decisions (follow-up)

Applied after the merge (branch `wp/54f-followup-owner-decisions`); where they differ, they supersede the notes above.

**Confirmed, still valid:** the link page at `/download#<token>` (browser navigations redirected there, curl unchanged); assets chosen per series; the quota note as a statement; labels read from any `label` string; the one-field clinical filter; the form's device draft (it now also keeps the new "Protect the link with a code" option); the link token made in the page. "No new API operation" still holds: the follow-up adds a query parameter and a header, not an operation, so the authz sweep and `a11y-routes.spec.ts` are unchanged.

**A. Optional protected links with a code** (arch §18 "As built: protected links", `specs/export/api-v1.md` §2, §5, §6, Unreleased in `specs/README.md`, spec §4 and §14, the threat model, the install guide's "Export downloads"):

- **API:** `PUT …/link` takes an optional `code`; migration `0023` adds `exports.link_code_hash` (SHA-256 salted with the export ID; listed in spec §4); `ExportOut.linkProtected`. Every `/x/` answer about the export needs the code in `X-Ygg-Link-Code` (403 `link-code-required`, 403 `link-code-invalid`, 429 once the client's or the link's nine misses a minute are used up, the right code included; `ratelimit.check` reads a counter without counting). `export.link-code-refused` is audited once per export, network and hour. A part link with `?format=json` answers `PartDownload {url}` (for the link page, which must send the header).
- **Code:** made in the browser (`newLinkCode`): 20 characters of Crockford's base32, 100 bits, grouped 5-5-5-5; the server normalises case, hyphens, spaces and O/I/L and refuses other shapes (`invalid-link-code`). Admins cannot choose one: a fixed high-entropy shape keeps a fast salted hash sufficient (arch §18 says why). The sealed `export-link` copy holds `<token>\n<code>`.
- **Web:** New export option "Protect the link with a code" (host destination; autosaved), the started panel shows the link, code and curl command (the URL-list form, since the part count is not known yet); the exports list shows a "Link with a code" badge, Copy link shows the code, "Copy the link and code" and the curl command with the header; Replace link has a checkbox (preset to the current state). The link page asks for the code (memory only), says when it is wrong, then downloads parts through `?format=json` and a navigation. Messages and guide texts updated; no new `data-guide` anchor is used by a tour.
- **Scripts:** `node scripts/export.ts start --protect [--code-out <file>]`; `status` prints the code.
- **Tests:** `test_export_links.py` (`test_protected_links_need_their_code`, `test_wrong_codes_are_rate_limited_per_address_and_per_link`, `test_curl_downloads_with_a_code`, the curl binary with the header through the redirect to Garage); `export.test.ts` (codes, curl commands, the sealed text); `e2e/export.spec.ts` (Replace link with a code: the code shown and shown again by Copy link, the old token unknown, the link page refusing a wrong code and downloading with the right one typed in lower case, curl refused without the header and the shown command downloading the same zip; revoke then needs the code before saying revoked); `deploy/smoke.sh` protects the multi-part export's link, checks 403 without the code on the link, the URL list and a part, and downloads every part with the header.

**B. The bundled export worker on by default:** see WP-54e's follow-up.

**Verification** (follow-up): `make check` green (pytest 1247 passed, 7 skipped; web 390 with the messages check and `tours.test.ts`); `make gen` no drift; `make e2e` on a fresh `ygg_e2e` 109 passed, 2 skipped; `make smoke` green (20 passed) with the export worker started by default (no profile), the protected multi-part link refused without its code (link, URL list, part: 403) and downloaded with it. `docker compose config` and a Compose test project checked that `YGG_EXPORT_WORKER_REPLICAS=0` leaves the service without a container and removes a running one on `up -d --wait`.

**Gotcha:** the New export panel now shows the started export's link (`export-link-value`) next to the Copy link dialog's: E2E reads the dialog's (`getByRole("dialog")`).
