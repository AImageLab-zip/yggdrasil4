# WP-79 · Institution name and the installation's processor catalog

- **Status:** todo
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

(to fill in)
