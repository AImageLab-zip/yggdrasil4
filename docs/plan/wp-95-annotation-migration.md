# WP-95 · Annotation migration on manifest edits

- **Status:** done-with-followups
- **Phase:** 2 (item 19, [later-phases.md](later-phases.md))
- **Depends on:** WP-81
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 19 and the owner's decisions there first)

## Goal

A manifest edit can remove or rename a label, option or task in use, by migrating or archiving the annotations that use it.

## Scope

- At publish, the admin chooses per affected item: map to another label or option, or archive; migration runs in the admin's browser (re-encrypting as needed) and is recorded in the audit.
- Archived annotations stay readable and exportable.

## Acceptance

- E2E: remove the Sex option "Male" from seed-demo by mapping it, publish, see the answers migrated.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists now** (architecture §32 is the design record)

- **Contracts 1.21.0** (additive): envelope `archived` (`{at, manifestVersion}`) and `provenance.migratedBy`; entity-meta patient `archivedForm` (`{field, value, manifestVersion}`); manifest rule 6 and annotation rule 4 updated; `export/native-v1.md`: documents carry `archived`, task tables an `archived` column after `modified`. Fixtures in `specs/fixtures/annotation/envelope-v1` and `data/entity-meta-v1`.
- **API**:
  - Migration `0035`: `annotations.archived_at`, `archived_version` (check: archived implies tombstoned), index `ix_annotations_archived`; `annotation_revisions.migrated_by`. Spec §4 lists them.
  - `annotations/migration.py`: `Migration` (`archive`, `revisions`, `patients`, ≤ 10 000 each), `archive()` (before the orphan check; also region annotations on them) and `migrate()` (after the version row; members' annotations only, 422 `migration-processor`; 409 `revision-conflict`; patients through `EncMeta.store`, 409 `stale-revision`). `PublishManifest.migration` in `projects/manifests.py`; 422 `migration-unexpected` on version 1. Audit `annotation.archive`, `annotation.migrate`, `patient.migrate`.
  - `GET …/annotations?archived=true`; `AnnotationOut.archived`, `Provenance.migratedBy`; lease envelopes carry `archived`. `service.kept()` (live or archived) for referenced assets, export inputs and leases; the retention purge skips archived rows; `service.tombstone` turns archived rows under deleted data into plain tombstones.
  - Tests: `apps/api/tests/test_annotation_migration.py` (archive unblocks a removed task, archived listing, purge, series deletion; migrated revisions keep status and review, conflict, epoch and version-1 refusals; processors archived not migrated; patients; a refused publication rolls back the archive).
- **SDK export worker**: documents copy `archived`; task tables `archived` (`test_export_formats.py`).
- **Plugin API**: `References.rename(body, map)` (required; `renamed`, `renamedSet` helpers), implemented by single, multiple, ordinal, the labelled shapes, labelmap, ontology terms, relations, temporal intervals and frame tags, signal intervals and events.
- **Web**:
  - `wizard/migration.ts`: `surveyUses` (tasks removed or redefined, removed IDs, unknown types, unreadable payloads; form fields from the project index), `buildMigration` (maps or archives, re-validates mapped bodies under the new config, seals revisions for `task@<version>` and patients' metadata at revision + 1), tested in `migration.test.ts` with a copying worker.
  - `wizard/MigrationDialog.tsx`: groups per task or field, a Select per removed ID (Archive by default, or "Map to …"), notes on processors, blocks on unreadable patients, publishes with the migration; a server refusal closes it and lands on the step's fields as before. `ReviewStep` opens it instead of the old "Removal blocked" dialog (removed with `countUses`/`usesProblems`). `setup.publish` takes the migration.
  - `pages/Archive.tsx` (`/projects/:id/archive`, link `project-archive` on the project page from version 2): archived annotations and answers, decrypted here, names from the current manifest. Tour `guides/tours/archive.json`, project tour step, review guide text, what's new `migration`. a11y `ROUTES` lists it.
  - Export page: "Also archived annotations of these tasks" (`ExportForm.archived`, `AnnotationChoice.archived`, `taskAnnotations(…, archived)`).
- **E2E**: `e2e/annotation-migration.spec.ts` (acceptance: seed-demo's manifest, Sex "Male" removed by mapping it to a new option "Man", the answers migrated; a Landmarks label in use archived and shown on the Archive page; axe); `e2e/wizard-edits.spec.ts` rewritten for the dialog (cancel publishes nothing, a removed task archives, a late annotation makes the server refuse, a form option mapped, a retyped task archived).

**Verification**

- `make check`: green (pytest 1824 passed, 8 skipped; Vitest web 591 passed; every package suite).
- `pnpm --filter @yggdrasil/web e2e annotation-migration wizard-edits a11y-routes --project chromium --retries 0`: 9 passed.
- `make e2e`: 184 passed, 3 skipped (opt-in), 11.1 min.

**Decisions** (taken without the owner; recorded in architecture §32)

- **Archive = a tombstone that stays** (`deleted_at` plus `archived_at`), so no live query, index or progress count changes; read-only.
- **The migration travels in the publish request**, applied in one transaction with the version: never half-migrated. The cost is the request size (16 MiB by default) and 10 000 objects per kind.
- **Archive is the default choice**; mapping is explicit. Whole tasks or fields, unknown types and unreadable uses can only be archived.
- **Processors' outputs are archived, never migrated**: only their processor signs them.
- **Accepted annotations are migrated** (status and review kept): the change is the manifest's.
- **The acceptance E2E runs on a fresh project with seed-demo's manifest**, not on seed-demo itself: other specs, in parallel, filter seed-demo's patients by "Male". Seed-demo's Sex has only two options (the editor keeps at least two), so the test adds "Man" first, then removes "Male" and maps it.
- **The Archive page reads only the current manifest**: the worker verifies only the latest version against the log (G2-M7); removed labels, tasks and fields show their IDs.

**Follow-ups**

- Migrations larger than one request (chunked or resumable publication).
- The Archive page: names from older manifest versions (a worker check of a historical version against its log record); archived annotations shown in the workspace.
- Export: archived annotations of tasks the current manifest no longer has (the Export page offers current tasks only, and grant scope checks the type against the latest version).
- The task editor still disables the type of a task in use: removing the task (its annotations are archived) and adding a new one is the way; enabling the select with an archive warning is a follow-up.
- An option, level or label used by an annotation written after the survey is orphaned silently (limit 12, narrowed).

**Gotchas**

- ICU select keys must be identifiers: `unknown-type` is passed as `unknownType`, and the holder as `task`/`field` strings (a boolean select does not format).
- `tasks.manifest()` caches parsed versions: `migrate()` checks the new version's tasks from the document in hand, never through the cache, since the transaction may still roll back.
- Archived rows have `deletedAt` set: code that filters tombstones with `!row.deletedAt` drops them, which is what live views want; the export's `taskAnnotations(…, true)` adds them back explicitly.
