# WP-84 · Ontology terms, relations and attachments

- **Status:** todo
- **Phase:** 2 (item 13, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 13 and the owner's decisions there first)

## Goal

Annotations can carry coded terms, refer to each other, and attach files.

## Scope

- Ontology term task type: labels or answers coded with SNOMED CT, RadLex or a project's own code list (code, scheme, meaning), searchable picker.
- Relations: a task that links two annotations (e.g. lesion A is the same as lesion B at a later timepoint), with a typed relation.
- Attachments: a task type that attaches a file (PDF, report, archive) to a patient, study or series, encrypted like any asset and never parsed.
- Export of all three in the native layout and tables.

## Out of scope

Ontology servers; terminology licensing.

## Acceptance

- E2E: code a finding, relate two shapes across timepoints, attach a PDF; reload and export.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
