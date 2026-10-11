# WP-79 · Institution name and the installation's processor catalog

- **Status:** done
- **Phase:** 2 — Parity and migration (item 21, [later-phases.md](later-phases.md))
- **Depends on:** G2 (passed)
- **Spec:** §4 (plaintext metadata), §10 (processors), §11 step 6 (the wizard's processor step), §16 (one institution per installation); `docs/architecture.md` §4.6, §13 (processor registration), §16

## Goal

Every installation names the institution that hosts it and offers its own processors: a superadmin keeps a catalog of processor descriptors, and project admins pick from it instead of uploading a file. Every installation's footer keeps "Developed by AImageLab".

## Inputs from earlier WPs

- WP-29 to WP-31, WP-48: a processor joins a project when an admin's browser signs its registration (descriptor hash, public keys, access) into the project's signed history; the wizard's processor step adds a manifest entry from a descriptor file (`Add from a descriptor file`), and the Processors page registers it (`Register a processor`: descriptor, public keys, `Sign and register`).
- WP-32, WP-33, WP-75: the superadmin console (`/admin/...`, `Superadmin` routes, plaintext metadata only).
- WP-35, PR #100: the landing site's `YGG_OPERATOR*` build-time settings name the operator on the terms and privacy pages; the app and API have no institution name.
- The About dialog credits AImageLab (`about.creditsText`); there is no footer credit.

## Scope

- **Institution name:** an instance setting (`YGG_INSTITUTION_NAME` or a console-editable value: choose and record), served to the web app by a public endpoint (no sign-in needed, so the sign-in page can show it), listed in spec §4. Shown in the header or About box and in emails. An installation without one shows no institution, never AImageLab's.
- **Footer:** "Developed by AImageLab" in every installation's footer, linking to the landing site or AImageLab's page, independent of the institution name.
- **Catalog backend:** a table of catalog entries (descriptor bytes and its SHA-256, optional image reference by digest, a short note, created and withdrawn times, the superadmin who added it), validated against `specs/processor/descriptor-v1.schema.json` with the same checks as registration; `Superadmin` routes to list, add, edit the note and image, and withdraw; a member route that lists active entries for projects. Audit every change. Gates in `test_authz_sweep.py`.
- **Console:** a "Processors" section: list, "Add from a descriptor file", entry details (name, version, inputs, outputs, access, triggers, image, note), withdraw.
- **Projects:** the wizard's processor step and the Processors page list catalog entries with the badge "Offered by {institution}"; picking one adds the manifest entry exactly as a descriptor file would (the descriptor bytes are the catalog's); uploading a descriptor file stays. Registration is unchanged: the admin pastes the processor's public keys and signs. A withdrawn entry stays usable in projects that already registered it, and is no longer offered.
- **Trust wording:** the badge and the entry's details say the installation offers it, never that it is verified; a picked entry's descriptor is checked by hash at registration like any other.
- **Docs:** spec §4 and §10, `docs/architecture.md` (the catalog is a server-side offer, why that is safe), the console and processor docs on the landing site, guides for the new console section and the changed wizard step, `WHATS_NEW`.

## Out of scope

The enrolment flow (operator's machine sends its public keys with a one-time code); signed catalogs; running processors for other institutions.

## Acceptance

- API tests: catalog CRUD as superadmin, refused for others; invalid descriptors refused; withdrawn entries not listed to members; audit entries.
- E2E: a superadmin adds the threshold descriptor to the catalog; a project admin adds it from the catalog in the wizard, publishes, registers it with keys and runs a job; the badge shows the institution name; the footer shows "Developed by AImageLab".
- axe passes on the new and changed routes (`a11y-routes.spec.ts`); `tours.test.ts` passes.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Institution name:** `YGG_INSTITUTION_NAME` (`settings.institution_name`, at most 200 characters, blanks collapsed, blank = none), an API setting rather than a console-editable value (recorded in architecture §12: an installation's identity belongs with its deployment settings, needs no table, migration or audit, a restart applies it). Served by the public `GET /v1/instance` (`institutionName`); `deploy/compose.yml` passes it to the API and the job worker, `deploy/.env.example` documents it. Web: `api/instance.ts` `useInstitution()`; `shell/Credit.tsx` `InstitutionName` (header beside the logo, hidden at phone width; under the lockup on sign-in, the request form and the download page; `data-guide="institution"`) and `DevelopedBy` ("Developed by AImageLab", linking https://aimagelab.unimore.it in a new tab, `data-guide="developed-by"`) in all four footers (`shell/Layout.tsx`, `SignIn`, `RequestProject`, `Download`); the About box lists "Installation" when set and its credit now reads "Developed by AImageLab, …". Emails: `mail.message()` ends every message (text and HTML) with "Yggdrasil at {institution}" when set, nothing otherwise.
- **Catalog backend** (`apps/api/src/ygg_api/processors/catalog.py`, model `CatalogEntry` in `processors/models.py`, table `processor_catalog`, migration `0028`): descriptor JSON, exact bytes and SHA-256, `image` (pattern `^[A-Za-z0-9][A-Za-z0-9._/:-]*@sha256:[0-9a-f]{64}$`), `note` (≤ 2000), `created_by`, `created_at`/`updated_at`, `withdrawn_at`; a partial unique index on the SHA-256 of entries on offer. Routes: `GET|POST /v1/admin/processor-catalog`, `PATCH /v1/admin/processor-catalog/{entry_id}`, `POST …/{entry_id}/withdraw` (`Superadmin`), `GET /v1/processor-catalog` (`CurrentAuth`, entries on offer, without author or withdrawal fields). Checks: bytes ≤ 64 KiB (`DescriptorBytes`), UTF-8 JSON object, schema via `registration.descriptor_problems(…, at="/body/descriptorBytes")` (the function gained the pointer prefix), 422 `descriptor-invalid`; 409 `catalog-duplicate`, `catalog-withdrawn`; 404 `not-found`. Audit (instance chain): `processor-catalog.add|update|withdraw` (`AuditAction`); an edit that changes nothing and a repeated withdrawal record nothing. Gates in `test_authz_sweep.py` (four `SUPERADMIN`, `catalog_list_offered` `USER`).
- **Web:** `processors/catalog.ts` (`offeredProcessorsQuery`: parses and hashes each entry's bytes in the browser and drops entries that are not valid descriptors, ignoring the server's parsed copy), `processors/CatalogDetails.tsx` (`OfferedBadge` "Offered by {institution}" / "Offered by this installation", `DescriptorDetails` with name, version, description, homepage, inputs, outputs, access, triggers, image, note, SHA-256 and the "not verified" sentence, `DetailsDisclosure`); the console's **Processors** section (`admin/ProcessorsPage.tsx`, route `/admin/processors`, nav `console-nav-processors`: "Add from a descriptor file" opens a dialog with the details, image and note fields, then "Add to the catalog"; each entry's details, Edit (image and note), Withdraw (alert dialog); withdrawn entries stay listed, `data-state="withdrawn"`); the wizard's Processors step lists "Processors this installation offers" with "Add to the manifest" (`wizard-catalog-entry`, `wizard-catalog-add`; `addParsed` is the shared path with the file chooser, so the bytes are kept on the device for the register dialog); the project's Processors page lists the catalog below the registrations (`processors-catalog`, with "Add in the setup wizard" for admins; `ProcessorsPanel` takes `catalog={false}` inside the wizard step); the register dialog offers a fitting catalog descriptor when the device kept no file (`register-catalog`, "not verified: check it is the file the processor runs with"). Problem types `catalog-duplicate`, `catalog-withdrawn` and `descriptor-invalid` have messages in `errors.ts`.
- **Guides:** new tour `console.processors` (`console-catalog-intro`, `console-catalog-add`, `console-catalog-entry`); `setup.processors` gained the `wizard-catalog` step and `processors` the `processors-catalog` step; `WHATS_NEW` gained `catalog` (`whats-new.catalog`: the catalog and the header's institution).
- **Docs:** spec §4 (catalog entry and instance settings rows), §10 (the catalog replaces the "Made by AImageLab" badge verified against a shipped key), §11 step 6, §13 (console Processors), §16 (institution name, the footer credit); architecture §12 (the catalog is a server-side offer and why that is safe; the institution name decision); the install guide (`YGG_INSTITUTION_NAME`, a "Processor catalog" section) and the processor SDK page (registering from the catalog); `later-phases.md` item 21 marked done.

**Verification** (this session)

- `make check`: green (pytest 1486 passed, 8 skipped; Vitest web 508 passed, 1 skipped, and every other suite). `make gen` regenerated `apps/api/openapi.json`, `apps/web/src/api/schema.d.ts` and `src/i18n/en.json`. `pnpm --filter @yggdrasil/landing test`: built, 687 links checked, none broken.
- API: `apps/api/tests/test_catalog.py` (4 tests): add, member listing, duplicate, edit and clear with null, unchanged edit not audited, withdraw (idempotent, no longer listed to members, still to superadmins, then 409 on edit), re-adding a withdrawn file, 404, the audit events in order; invalid descriptors (not JSON, not an object, not UTF-8, schema errors with pointers under `/body/descriptorBytes`), images without a digest, empty and oversized bytes, long notes; members get 403 `forbidden` and anonymous clients 401 on every superadmin route, 401 on the member route; the institution name on `/v1/instance` (blank and multi-line values normalized) and the email signature (and none without a name). `test_requests_users.py`'s exact `/v1/instance` bodies gained `institutionName`. `test_authz_sweep.py` passed with the five new gates.
- Web unit: `processors/catalog.test.tsx` (badge with and without a name, details never "verified", invalid entries dropped by the query).
- E2E (`CI=1 playwright test --retries 0`): new `processors.spec.ts` "catalog: a superadmin offers a processor; a project adds, registers and runs it" (the superadmin adds the threshold descriptor, with a per-run description, from the console with an image refused until pinned by digest and a note; axe on the dialog and the list; the project admin sees the institution in the header and "Developed by AImageLab" in the footer linking AImageLab's page, adds the entry from the wizard's catalog under "Offered by E2E Institute of Imaging", publishes version 2, registers it on the Processors page from the kept bytes and pasted keys, an upload starts a job the SDK runs with the catalog's file, `succeeded`; the superadmin withdraws it, the project's processor stays Active and the catalog no longer lists it). With it, `a11y-routes.spec.ts` (ROUTES gained `processors`, axe on `/admin/processors`), the rest of `processors.spec.ts`, `console.spec.ts`, `requests.spec.ts` and `sign-in.spec.ts`: 29 passed. Full `CI=1 make e2e` on a fresh `ygg_e2e`: 154 passed, 3 skipped (opt-in), none flaky, in 8.5 min. Screenshots of the console section, the wizard step (desktop and phone width) and sign-in were checked.

**Deviations and decisions**

- **Setting, not console value**, for the institution name (above). The landing site's `YGG_OPERATOR` (build time, legal texts) stays separate: the operator's legal name and the name the app shows may differ.
- **Member route without a project:** `GET /v1/processor-catalog` is instance-wide (`CurrentAuth`, gate `USER`) rather than per project: the catalog is the installation's plaintext offer, the same for every project, and lists no author.
- **The Processors page does not add manifest entries:** adding an entry is a manifest edit, so the page lists the catalog and links the wizard's step; the register dialog takes the catalog's bytes when the device kept none.
- **Withdrawal is final for the entry** (an image or note cannot change afterwards); the same file can be offered again as a new entry.
- **Emails** carry the institution as a signature line in `mail.message`, so every email (codes, invitations, requests, notices, exports) has it without changing each template.

**Follow-ups**

- The enrolment flow (the operator's machine sends its public keys with a one-time code) and signed catalogs stay later work (later-phases item 21).
- The console's audit page names only project objects; catalog events show the entry's short ID.
- `seed-demo` has no catalog entry; `scripts/` could offer the threshold descriptor if demos want one.

**Gotchas**

- The catalog is instance-wide: in the E2E suite every wizard sees every entry other tests added. The catalog test adds a descriptor with a per-run description (its own bytes, so a retry is never a duplicate) and the processor runs with that file. The register dialog prefers a kept file, then a fitting catalog entry; a file the admin chooses replaces either.
- The E2E API runs with `YGG_INSTITUTION_NAME="E2E Institute of Imaging"` (`e2e/env.ts` `INSTITUTION`).
