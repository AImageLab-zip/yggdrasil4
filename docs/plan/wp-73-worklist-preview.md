# WP-73 · Worklist form filters, wizard live preview, multi-sequence seed

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: ingest and de-identification)
- **Depends on:** after WP-54g (the last export WP)
- **Spec:** §11 (live viewer preview), §12 (worklist); `docs/architecture.md` §5, §11

## Goal

Members can filter the worklist by clinical-form answers, admins see their manifest in a live viewer while they edit it, and the seed exercises the multi-sequence hanging protocol.

## Inputs from earlier WPs

- WP-20: the worklist has no UI for clinical-form filters, although the index supports `FormFilter`.
- WP-15, 16, 34: spec §11's live viewer preview in the wizard is missing; WP-34 previews only the upload form and the task panel.
- WP-24: the seed has no multi-sequence study for the `t1-t1c-t2-flair` hanging protocol.

## Scope

- **Form filters:** a filter control per clinical-form field type (choice, number range, text contains) on the worklist, composed with the existing filters and kept in the URL.
- **Live preview:** the wizard's structure and tasks steps show the workspace (viewer with sample data from the seed or a bundled synthetic series, the generated task panel) for the draft manifest, updated as it changes.
- **Seed:** a synthetic MR study with T1, T1c, T2 and FLAIR series, so the hanging protocol opens in `make seed` projects and E2E.

## Out of scope

Saved worklist views.

## Acceptance

- E2E: filter the worklist by a form choice and a number range; reload keeps the filter.
- E2E: editing a task in the wizard updates the preview's panel; the preview uses no project data that is not the user's.
- E2E: the seeded MR study opens in the four-sequence layout.
- `make seed` is idempotent; `make check` and `make e2e` are green; the a11y sweep covers the preview.

## Handoff notes

*Written by the session that executes this WP.*
