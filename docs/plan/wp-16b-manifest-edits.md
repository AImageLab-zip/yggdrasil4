# WP-16b · Manifest edits after publishing

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-16, WP-19, WP-25
- **Spec:** §6 (manifest changes that would orphan annotations), §11 (edits after data exists)

## Goal

Admins keep editing a published manifest safely: every change is a new signed version, and changes that would orphan annotations are blocked. (Split from WP-16 at G1.)

## Inputs from earlier WPs

- Each published manifest has `manifestVersion` one higher than the previous; `GET …/manifests` and `GET …/manifests/{version}` return exact bytes (WP-09).
- WP-25 implements `manifests.orphan_problems`: the server refuses a version that removes a task with live annotations, or changes its type, level, modality or `regionOf` (code `orphan`, pointer `/manifest/tasks` or the changed member). Option, level and label IDs live inside encrypted bodies, so only clients can count them: the client check below covers options and levels as well as labels (WP-25 handoff).
- WP-19 decrypts rows and small objects in the worker; WP-25 lists annotations by task.

## Scope

- **Edit mode** of the wizard steps on a published manifest, producing the next version.
- **Diff view** between the published version and the draft (added, removed and changed tasks, options, labels and modality entries).
- **Server orphan errors** shown against the step and field they concern.
- **Client-side label, option and level orphan check:** for each label, option or level the draft removes, decrypt the bodies of the affected tasks' annotations in the worker, count the uses, and block the removal while any remain, showing the count.

## Out of scope

Migrating or archiving annotations to unblock a removal (Phase 2, with export and snapshots).

## Acceptance

- Removing a label in use is blocked and the dialog shows the count; removing an unused label publishes version n+1.
- A server-side orphan refusal (a removed task with annotations) is shown on the right field.
- `make check` is green.

## Handoff notes

**What exists**

- **Plugin contract:** `AnnotationTypePlugin.references` (`packages/plugin-api`, type `References`): `defined(config)` lists the config IDs bodies may name, `used(body)` those a body names. Implemented by single and multiple choice (options), ordinal (levels), point, box, polygon and labelmap (labels); tests in each plugin's `tests/types.test.ts`.
- **Worker:** `openAnnotations(projectId, items)` (`crypto/service.ts`, `openPayloads` in `crypto/data.ts`) opens `annotation-payload` objects bound to the annotation ID and revision, with derived or sealed keys, and validates `annotation/payload-v1`; a bad item returns `{id, revision, error}` (`authentication-failed`, `malformed`, `no-epoch-key`, `invalid-payload`). Bodies are left to the type's plugin. Test in `crypto/data.test.ts`. WP-26 can reuse it to read annotations.
- **Wizard** (`apps/web/src/wizard/`, `pages/ProjectSetup.tsx`):
  - `WizardState` gains `base` (the published text, names opened), `editing`, `readOnly`, `startEditing`, `discardEdits` and `refuse`. With a published version and no draft the steps are read-only (`ReadOnly`, `useDraft` and the Basics, Modalities and template controls follow `readOnly`); "Edit the manifest" (`manifest-start-edit`) saves a draft of version n+1 from `base` with the published switch, "Discard the draft" (`manifest-discard`) deletes it. The draft store, rules and steps are the WP-15/16 ones.
  - `diff.ts`: `manifestDiff(published, draft)` (modality entries and tasks added, removed, changed; per changed task the items of every config list with IDs; other members as a whole; reordered lists), `hasChanges`, `configItems`. The review step's "Changes from version n" section (`wizard-changes`) shows it; publishing an unchanged draft is disabled.
  - `orphans.ts`: `removedReferences(published, draft, registry)` (IDs removed from tasks kept with the same type), `countUses(queryClient, projectId, removals, registry)` (pages of 1000 of `GET …/annotations?task=`, decrypted in the worker, bodies checked by the type, uses counted per ID; unreadable or invalid ones counted apart) and `usesProblems`. The review step runs them before `publish`; any use opens the "Removal blocked" alert dialog (`orphan-dialog`, counts in `orphan-uses`) and sends nothing.
  - Refusals: `DraftProblem.source` gains `uses` (with `uses: {id?, count}`); `blocksPublishing` tells them and `server` problems from the rest. They stay attached to the text that was refused, count in the step badges, list with the publish button, and show where they point: `/tasks` (a removed task) under the task list, `/tasks/i/level|modality|regionOf` on that select (`TasksStep` `fieldErrors`), `/tasks/i/config` (uses) in the task's card. `describeProblem` (ProblemList) words them.
  - Project page: admins of an active project with a manifest get a "Manifest" link (`project-manifest`) to the wizard's review step.
- **E2E** (`e2e/wizard-edits.spec.ts`; `FreshProject.createSeries` and `annotate` in `e2e/fresh.ts` write rows and annotations from Node): a label in use (`nodule`) is blocked with "used by 1 annotation" in the dialog and the task card, and nothing is published; removing an unused label and an unused option publishes version 2 with exactly those gone; removing a task with an annotation shows the server's `orphan` refusal with the publish button and under the task list. axe in both themes on the review step with changes, and with the dialog open.

**Verification:** `make check` green (pytest 659; Vitest web 109, crypto 181, plugin-api 29, classification 16, geometry 6, segmentation 4, …). `make gen`: no drift. `CI=1 pnpm exec playwright test --retries 0` (the whole suite): 38/38; `wizard-edits` and `wizard` specs with `--repeat-each 3`: 10/10. New unit tests: `src/wizard/diff.test.ts` (diff, removed references, uses problems), the worker's payload test in `src/crypto/data.test.ts`, and the plugins' `references`.

**Decisions and deviations**

- **The orphan check runs at publish time**, not on every edit: it decrypts every live annotation of each affected task, so it runs once, when the admin publishes, and its result stays on the draft text it checked.
- **Unreadable annotations block removals** in their task: a payload the admin cannot open, or a body its type rejects, might use the removed ID.
- **Only current revisions of live annotations count.** Older revisions record the manifest version they were made under (spec §6) and stay reproducible from it.
- **Declarations are required before version 1 only.** Later versions need the project key; projects published by other clients (seeds, tests) may have none recorded.
- **Clinical form options are not checked.** Rule 6 covers annotations; patients' form answers live in their `enc_meta` (see follow-ups).
- **No server change.** The server's `orphan` pointer for a removed task stays `/manifest/tasks`; its detail names the task.

**Follow-ups**

- **Clinical forms:** removing a clinical form field, or an option or level of one, that patients answered is not blocked; the index (`projectIndexQuery`) has the answers, and `references` applies to them as it does to tasks.
- **Race:** an annotation written between the count and the publication can still use a removed ID; only a server that could read bodies could close it. Migrations (Phase 2, later-phases item 19) are the real fix.
- **Types without a plugin in this app** are not checked for removed IDs.
- **Not editable yet** (unchanged from WP-16): an existing task's type, option and label guidelines, a code's `display`.
- **Release:** the specs changelog still has unreleased entries; tag `specs-v1.1.0` with the next minor release.

**Gotchas**

- Single and multiple choice need two options (`minItems`): their remove buttons stay disabled at two.
- `FreshProject.createActive` records no declarations; the wizard no longer needs them after version 1.
- The publish button of an edited draft is enabled while refusals are shown: pressing it again re-runs both checks on the same text.
