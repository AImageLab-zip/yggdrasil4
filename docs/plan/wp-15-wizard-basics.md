# WP-15 · Wizard I: basics, members, publish

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-13, WP-14b
- **Spec:** §7 (anonymization declaration), §8 (unrecoverable data if all admins lose access), §11 (steps 2, 7, 9; templates); `docs/architecture.md` §3, §4.5

## Goal

A project admin turns a project shell into an active project with a signed first manifest.

## Inputs from earlier WPs

- A shell is created by a superadmin (`POST /v1/admin/projects`) or `ygg-admin create-project`; its `adminEmail` becomes the creator and only admin. The creator must post the **genesis** record (`POST …/genesis`) before any other record (WP-09).
- Keying is `POST …/epochs` with epoch 1 (no chain entry), which moves `shell → keyed`. The project becomes `active` once two admins of the log hold a wrap (WP-10). Invitations work while the project is a shell.
- Publishing is `POST …/manifests` with a signed `manifest` record over the exact UTF-8 bytes; errors come back as 422 `manifest-invalid` with JSON pointers rooted at `/manifest` (WP-09).
- Project fields: `PATCH /v1/projects/{id}` (title, summary, `protocol` and `notes` as `EncryptedText` at the current epoch); sites CRUD under `…/sites`. Retention and ethics reference live in manifest `settings` (WP-01).
- Templates: `specs/templates/*.json` (WP-01).

## Scope

- **Wizard frame:**
  - step navigation; placeholders for the structure, modalities and tasks steps (WP-16), processors (WP-31) and guides (WP-34);
  - a manifest draft with per-step validation: Ajv against `specs`, plus the manifest rules 1, 2, 4 and 5 of `specs/README.md` in TypeScript (shared with WP-16);
  - the draft persisted in IndexedDB, encrypted under an identity-derived key (there is no epoch key before keying), and resumable.
- **Basics:** title, summary, protocol and notes, sites, retention period, ethics approval reference.
- **Declarations:** the anonymization declaration (spec §7) and the acknowledgement that data is unrecoverable if every admin loses access (spec §8). Both are required before keying and are recorded as audit events through a small new endpoint (audit action `project.declare`, appended with `audit.append` in the same transaction).
- **Keying:** genesis (if missing) and epoch 1 generated in the worker.
- **Members:** reuse the WP-14b invite flow. The step requires at least two admins and says plainly why.
- **Review and publish:** a summary plus the manifest JSON; the manifest is signed in the worker and published; the page shows when the project becomes active.
- **Templates:** import a manifest JSON (validated) and export the current one as a reusable template. The starter templates from `specs/templates` are offered.

## Out of scope

The structure, modalities and tasks steps (WP-16), and edits after publishing (WP-16b).

## Acceptance

- E2E: shell → basics and declarations → keyed → second admin admitted → publish v1 → project active, with the declaration events in the audit tab.
- An imported template validates and round-trips byte-for-byte through export.
- The TS manifest rules agree with the server: move the cases of `test_rules_beyond_json_schema` (`apps/api/tests/test_manifests.py`) into shared fixtures under `specs/`, each naming its expected rule, and run them in pytest and Vitest with identical results.
- `make check` is green.

## Handoff notes

**What exists**

- **Shared manifest rules:**
  - `specs/src/rules.ts`: `manifestRuleProblems(manifest, { latestVersion, epoch })` (exported by `@yggdrasil/specs`) checks rules 1, 2, 4, 5 and the new rule 7 (encrypted text epochs) with the server's pointers (relative to the manifest) and codes.
  - `specs/fixtures/manifest-rules/<rule>-<case>.json` (`rule`, `description`, `latestVersion`, `epoch`, `manifest`, `problems`): eight fixtures replacing the single `test_rules_beyond_json_schema` document. pytest (`apps/api/tests/test_manifests.py`, parametrized; the server's pointers minus `/manifest`) and Vitest (`specs/tests/rules.test.ts`) assert identical problem sets, and both check that each fixture is schema-valid.
  - `specs/README.md` lists rule 7 and the problem codes per rule.
- **API:** `POST /v1/projects/{id}/declarations` (`manifest.edit`; body `{anonymization: true, unrecoverableData: true}`, both literally true, else 422) appends a `project.declare` audit event (object = project) in the same transaction; 204.
- **Crypto:**
  - `packages/crypto`: `draftStoreKey(identity, userId)` (`HKDF(identity secret, "YGG1 draft-store" ‖ userId)`), specified in specs/ygg1 §10.2 with the small-object type `draft-store`.
  - Worker (`apps/web/src/crypto/service.ts`): `signGenesis(projectId)` (refused once this browser verified a log of the project), `createFirstEpoch(projectId)` → `FirstEpoch` (`record`, `wraps` to the replayed members; `Rotation` now extends it), `signLogRecord` also signs `manifest` records, and `loadDraft` / `saveDraft` / `deleteDraft` over `crypto/drafts.ts` (IndexedDB `ygg-drafts`, entries `[userId, id]`, sealed under the draft-store key; an entry of an earlier identity reads as absent).
- **Page:**
  - `projects/data.ts`: `ProjectKeys.log` is `null` while the log has not started (a shell before genesis), instead of failing first contact; `KeyNotice` and the overview's signed-history section handle it.
  - `projects/members.ts` exports `signed` and `onLatestLog`; `pages/Members.tsx` exports `MembersPanel` (notices, table, dialogs, auto-admit) and `InviteDialog`, which the members page and the wizard share.
  - `api/client.ts`: `ApiError.errors` (the problem's `InvalidParam`s).
- **Wizard** (`/projects/$projectId/setup?step=…`, `pages/ProjectSetup.tsx` and `wizard/`):
  - `steps.ts` (step IDs; the router imports only this), `manifest.ts` (`emptyManifest`, `editManifest` (canonical text: two spaces, schema member order, final newline), `checkManifest` (JSON → Ajv standalone schema → client rules), `stepOf(pointer)`), `draft.ts` (`draftQuery` under `KEYED`, `saveDraft` writes serialized per project, `deleteDraft`), `setup.ts` (`declarationsQuery` from the audit chain, `declare`, `keyProject` (genesis if the log is empty, then epoch 1 through `onLatestLog`), `publish` (SHA-256 of the UTF-8 bytes, signed `manifest` record, draft deleted), `manifestQuery`), `templates.ts` (the four `specs/templates` as raw text via `import.meta.glob`).
  - Steps: Basics (`BasicsStep.tsx`: title and summary, encrypted protocol and notes once the admin holds the key, sites, retention and ethics reference in the draft), Declarations and keys (`KeysStep.tsx`), placeholders for structure, modalities, tasks, processors and guides (`PlaceholderStep.tsx`, listing the draft's problems there), Members (`MembersStep.tsx`: why two admins, admin count, the members panel), Review and publish (`ReviewStep.tsx`: summary, problems by step, manifest JSON, publish, then published version and active/waiting state). `TemplateActions.tsx`: start from a starter, import a file (refused unless JSON and schema-valid; rule problems are kept and shown), export the exact draft text.
  - Once a version is published the wizard shows it read-only (edits after publishing are WP-16b).
- **E2E:** `FreshProject.createShell(label)` (`e2e/fresh.ts`); `e2e/wizard.spec.ts`: shell → template, settings, site → declarations → key (status Keyed) → encrypted protocol → second admin invited, sets up keys, admitted on the admin's reload (status Active) → publish v1, whose server bytes equal the expected canonical text → `project.declare` in the audit tab; axe in both themes on basics, keys, members and review. Second test: an invalid import is refused; a tab-indented, non-ASCII, newline-less manifest imports and exports byte for byte, before and after a reload (resumable draft).

**Verification:** `make check` green (pytest 601; Vitest specs 258, crypto 177, web 59, ui 32, plugin-api 29, …). `CI=1 pnpm exec playwright test --repeat-each 2 --retries 0`: 47/47. `make gen`: no drift.

**Decisions and deviations**

- **One `project.declare` event records both declarations**: the endpoint takes both or neither, so the audit chain needs no payload to tell them apart. There is no encrypted reason: declarations come before any epoch key.
- **Declarations are required before keying by the wizard, not the server**: `POST …/epochs` does not check for a `project.declare` event, so seeds, tests and other clients key projects as before. The server cannot verify the declaration's substance anyway (spec §7).
- **The draft is exact JSON text**, not an object: imports and starter templates keep their bytes until a step edits them; steps rewrite it canonically. A draft whose `manifestVersion` does not follow the published one is flagged (rule 5), never silently rewritten.
- **Imports are refused only for JSON or schema errors**; rule problems are imported and shown at the steps that own them.
- **Publishing needs the declarations and the key, not two admins**: the server activates the project when the second admin holds the key, before or after publishing.
- **Draft key:** a separate HKDF label rather than reusing the trust-store key, so the two local stores never share a key.

**Follow-ups**

- **WP-16:** fill the structure, modalities and tasks steps (replace their `PlaceholderStep` cases in `pages/ProjectSetup.tsx`; `stepOf` already routes their problems), build the built-in plugin registry the WP-13 notes ask for, and check rule 3 in the client (it needs the descriptors; `manifestRuleProblems` takes no registry yet). The encrypted-text switch for manifest names belongs there too.
- **WP-16b:** edits after publishing: the wizard is read-only once `manifestVersion` ≥ 1; start the next draft from the published text and enable `TemplateActions` again.
- **WP-31 / WP-34:** the processors and guides steps.
- **Spec §11's live preview** of the upload form and viewer is not built; it needs WP-16's structure and the viewers.
- **Release:** the specs README changelog has unreleased clarifications (rule 7, draft-store); tag `specs-v1.1.0` with the next minor release (WP-17 or WP-19).

**Gotchas**

- React Aria checkboxes hide their input: in Playwright click the label text, then assert `toBeChecked()`.
- The audit tab names the current user "You", not their email.
- `openedQuery` builds its key from the text's ID: never call it with a null text, even disabled (split the component instead).
