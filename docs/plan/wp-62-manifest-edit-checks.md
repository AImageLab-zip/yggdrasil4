# WP-62 · Manifest edit checks and hidden-task drafts

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-52; after WP-54g (the last export WP)
- **Spec:** §6, §11 (editing a published manifest); `specs/README.md` (rule 6); `docs/architecture.md` §3 (Manifest edits after publishing)

## Goal

A manifest edit cannot silently orphan answered clinical-form fields or skip types it cannot read, the few fields that should be editable are, and hidden tasks do not leave drafts behind on the server.

## Inputs from earlier WPs

- WP-16b: removing a clinical-form field, option or level that patients answered is not orphan-checked; the orphan check (`apps/web/src/wizard/orphans.ts`) skips types that have no plugin in this app; an existing task's type and an ontology code's `display` are not editable.
- WP-26: drafts of tasks hidden by show-if stay as drafts on the server when their section is submitted.
- Threat-model limit 12 (the orphan-check race) stays accepted; its real fix is annotation migration (Phase 2 item 19).

## Scope

- **Form fields:** the orphan check covers clinical-form fields, options and levels: it opens the patients' form values (entity metadata) and counts uses of removed IDs, blocking publish like other uses.
- **Unknown types:** a task whose type has no plugin in this app blocks the removal of its config items (or the publish) with a clear message, rather than passing unchecked.
- **Editable:** an ontology code's `display` is editable; an existing task's type is editable only while no annotation uses the task (the server's rule 6 still refuses it otherwise).
- **Hidden tasks:** submitting a section tombstones (or submits as empty, following spec §6) the drafts of tasks that are hidden at submit time; choose and record it.

## Out of scope

Annotation migration (Phase 2).

## Acceptance

- Vitest for the orphan counting of form values and for the unknown-type rule.
- E2E (`wizard-edits.spec.ts`): removing an answered form option is blocked with its count; editing an ontology `display` publishes; changing an unused task's type publishes and a used one's is refused.
- E2E: a hidden task's draft is gone (or empty) after its section is submitted.
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
