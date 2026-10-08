# WP-62 · Manifest edit checks and hidden-task drafts

- **Status:** done-with-followups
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

**What exists**

- **Orphan check** (`apps/web/src/wizard/orphans.ts`): `Removal` now has `holder` (`task` | `field`), `id`, `index` (−1 for a removed field), `type`, `kind` (`items` | `unknown` | `whole`) and `ids`; `Uses` gains `total`. `removedReferences(published, draft, registry)` lists, besides the options, levels and labels removed from kept tasks, (a) config changes of tasks and fields whose type has no plugin here (`unknown`; member order ignored, `stable` from `diff.ts`), (b) clinical form fields removed or retyped (`whole`), (c) options and levels removed from kept fields (`items`). `countFormUses(index, removals, registry)` (pure) counts them in the decrypted project index's patients (`meta.form`): IDs named by answers, answers of removed/retyped/unknown fields, and as unreadable both answers their type rejects and every patient row the index could not read. `countUses` dispatches: task removals to the annotations (an `unknown` task counts its live annotations without decrypting), field removals to `projectIndexQuery` (fetched fresh). `usesProblems` points at `/tasks/i/config`, `/structure/clinicalForm/i/config`, `/structure/clinicalForm/i/type` (retyped field) or `/structure/clinicalForm` (removed field).
- **Problems:** `DraftProblem.uses` is `DraftUses` (`holder`, `kind` incl. `unreadable`, `id`, `type`, `count`; `manifest.ts`); `describeProblem` words each (`wizard.problem.formUses`, `formField`, `formUnreadable`, `unknownType`, `formUnknownType`). The Structure step lists `/structure/clinicalForm` problems under the form (removed fields). The "Removal blocked" dialog names fields and their counts ("Unknown (unknown): answered by 1 patient", "Answered by N patients: …", unknown types).
- **Task type** (`TasksStep.tsx`): the "Type: X" line is a select (`data-guide="task-type"`, all built-in types, plus the task's own if it has no plugin); `retype` resets the config (`initialConfig`) and keeps the level if the new type offers it. While editing a published version, a published task's select is disabled while `GET …/annotations?task=&limit=1` finds a live annotation (or is loading), with "Annotations use this task, so its type cannot change."; `/tasks/i/type` problems (the server's `orphan`) show on it.
- **Code display:** `LabelsEditor` has a "Code display" field (empty removes `display`); `OptionsEditor` shows "Code display" for options that have a code (with "Code {code} of {system}"), so ordinal levels, choice options and labels can change it; timepoints and sequences (no codes) are unchanged.
- **Hidden tasks** (`annotate/session.ts` `withdraw(keys)`, `withdrawable(state)`; `AnnotateSection.tsx`): after Submit succeeds, the reader's drafts of the section's tasks and region answers that show-if hides are deleted on the server and the device. Unit test in `session.test.ts` ("withdraw (WP-62)").
- **E2E:** `e2e/wizard-edits.spec.ts` second test (form option answered by a patient blocked with its count in the dialog and the field card; a code `display` and an unused task's type publish version 2; the used task's type select disabled; a task retyped while unused and then annotated is refused by the server, the refusal on its type select); `e2e/hidden-tasks.spec.ts` (Lesion + description drafted, Normal hides the description, Submit leaves only `finding`, submitted). `FreshProject.createSeries` takes the patient's `form` values.
- **Docs:** architecture §3 (manifest edits: since WP-62) and §11 task panel (hidden tasks); `specs/README.md` rule 6 text and an Unreleased changelog entry (no schema change).

**Verification** (this session)

- `make check`: green (web 416 tests with the messages check, classification 18, geometry 8, pytest 1259 passed, 7 skipped, lint, typecheck, workflow check). `make gen`: no drift.
- New unit tests: `src/wizard/orphans.test.ts` (removed references for tasks, form fields and unknown types; `countFormUses`; problem pointers), `session.test.ts` withdraw, plugin component tests for the code display fields. `diff.test.ts` lost the orphan tests (moved).
- E2E: the whole suite (before the hidden-task spec's click fix): 130 passed, 2 skipped, the new hidden-task spec failed on a radio click (intercepted), fixed by clicking the label; then `hidden-tasks.spec.ts` alone passed, and failed with the `withdraw` call commented out (the hidden draft stays). Final `make e2e` on a fresh `ygg_e2e`: 131 passed, 2 skipped (opt-in).

**Decisions**

- **Hidden drafts are deleted, not submitted empty:** an empty submission would be a body of the type that says nothing, and clearing an answer already deletes its annotation (WP-26). Only drafts go (on the server or only on the device); submitted, accepted or rejected annotations of a hidden task stay, as do labelmap masks (owned by the labelmap store).
- **Unknown types block only while in use:** without a plugin the app cannot tell IDs in a config, so any config change of such a task (field) is blocked while live annotations use the task (patients answered the field); with no use it publishes.
- **A retyped or removed form field blocks on any answer**, whatever it says: the answers are bodies of the old type. A patient row the index cannot read blocks every form removal, as an unreadable annotation blocks its task's.
- **The type select is the UI half of rule 6** for tasks; the server remains the authority (the E2E covers an annotation that appears after the check).

**Follow-ups**

- The check is still not atomic with publishing (threat-model limit 12); migrations stay in Phase 2.
- A site-scoped admin's index holds only the patients they may see; form uses at other sites would not be counted by their app (admins are normally not site-scoped).
- If every visible answer is already submitted, a hidden task's draft stays until the section is submitted again (the Submit button is disabled with nothing to submit).

**Gotchas**

- In E2E, React Aria radios inside the task panel can have the click intercepted by the decorative circle: click the option's label text.
- The task type select is disabled while its "used" query loads, so E2E steps that retype wait for it implicitly through Playwright's enabled check.
