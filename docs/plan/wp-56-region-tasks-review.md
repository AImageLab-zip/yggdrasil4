# WP-56 · Region-level tasks II: queue, review, proposals and tour

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-55
- **Spec:** §6 (review, proposals), §10 (processor outputs), §12 (queue, guides)

## Goal

Region-level tasks take part in the whole workflow: the queue finds items that still need them, reviewers accept or reject them, processors can propose them, and the workspace tour explains them.

## Inputs from earlier WPs

- WP-55: region tasks in the panel, their autosave and submission.
- The queue skips region tasks (WP-26); the generated workspace tour leaves them out because the panel did not show them (WP-34 handoff, `apps/web/src/guides/`).
- Review mode (`annotate/ReviewSection.tsx`) and processor proposals (`annotate/Proposals.tsx`) work per section; processor results may target annotations (`specs/processor/api-v1.md`).

## Scope

- **Queue:** "Next item" counts required region tasks of existing shapes as open work; progress bars include them.
- **Review:** region answers appear under their shape in review mode, with Accept and Reject like other answers (status changes, with the review reason's autosave from WP-52).
- **Proposals:** a processor result whose target is an annotation shows under that shape in annotate and review mode; "Use this answer" works for it.
- **Tour:** the generated workspace tour gains a step for region tasks when the manifest has any (`guides/tours/`, messages in `guides/messages.ts`; `tours.test.ts` keeps anchors valid).
- **Console and progress:** task completion counts region tasks.

## Out of scope

New annotation types. Processor UI changes beyond showing these proposals (WP-65).

## Acceptance

- E2E: an item whose shapes still lack a required region answer is offered by "Next item", and is no longer offered once answered.
- E2E: a reviewer accepts a region answer and rejects another with a reason; statuses show on reload.
- E2E: a processor result targeting a box shows as a proposal under that box (written with the SDK or the dev processor path).
- `tours.test.ts` passes with the new step; `make check`, `make e2e` and the a11y sweep are green.

## Handoff notes

**What exists**

- **Queue and progress** (`apps/api/src/ygg_api/annotations/progress.py`): `parents_of(task, scope)` lists the live annotations a region task annotates (its `regionOf` task's, written by members) with the queue-order key of the target they are on; `queued_region(task)` (required, no show-if, a type the panel answers as a field: `tasks.answerable_region`, not `ygg.geometry.*` or `ygg.segmentation.*`); `_next_region` finds the first such annotation of the caller's lacking the caller's answer (a draft counts). `next_item` merges it with the level tasks: the item is the parent's target (series or image) and `tasks` names the region task. Progress at the region level now has `targets` = members' live parent annotations and `completed` = those with `readers` done answers (answers on a processor's proposal do not count); the panel's progress bars and the console's task completion show them like other tasks with no client change (`targets` is no longer null for region tasks).
- **Review** (`annotate/ReviewSection.tsx`): each reviewable shape or mask item (`data-guide="review-item"`, now with `data-annotation`) lists the reviewable answers of its region tasks under a "Region tasks" heading (`data-guide="review-regions"`, items `review-region-item`), each with its author, status, body, reason and Accept/Reject (the WP-52 verdict drafts). `TaskPanel` passes `regionTasks`.
- **Proposals**: nothing new was needed in annotate mode: WP-55's `fieldBlock` already renders `Proposals` for region tasks with the parent annotation as target, so a processor's answer on a reader's box shows under the selected box and "Use this answer" adopts it (its `derivedFrom` names the proposal). In review mode it shows as a region item of the box (author "Processor …").
- **Tour** (`guides/generate.ts`): `regionSteps(task, options)` adds, after a shape or labelmap task's label steps, one step on `task-<id>` titled "{task}: region tasks" naming the region tasks (and, when one is required, the pending mark and that Next item counts them), with their guidelines; region-level tasks get no step of their own (`guide.task.region`, `regionRequired`, `regionTitle` in `guides/messages.ts`). `tours.test.ts` checks a dental template with a region task; `generate.test.ts` the text.
- **E2E helpers** (`e2e/fresh.ts`): `proposeAnswer(file, task, type, target, payload)` writes a processor answer with no asset (a region task's on `{kind: "annotation"}`), sharing `result()` with `propose`.

**Verification** (this session)

- pytest `test_region_tasks_in_queue_and_progress` (queue order across two series, per reader, a draft answer leaves it, submitted answers complete, a processor's answer counts neither as target nor completion, deletion); `test_progress_counts` now expects 0 region targets on an empty project.
- Vitest: `generate.test.ts` (region step text and position; none without region tasks), `tours.test.ts` (the new step's anchors and messages).
- E2E `region-tasks.spec.ts` (9 tests): the processor answer shows under the box, "Use this answer" adopts it and the saved answer derives from it; a reviewer accepts one region answer and rejects another with a reason, statuses and reason back after a reload and on the server; Next item shows an empty queue, then (a box without its required answer) opens the series with that box marked, and once answered the queue is empty again.
- `make check`: green (web 402 tests, cornerstone 57, pytest 1258 passed, 7 skipped). `make e2e`: 117 passed, 2 skipped (opt-in), the a11y sweep included.

**Deviations and decisions**

- **Whose shapes are open work:** only the caller's own: region answers annotate what a reader drew, as the panel shows them (WP-55), so `readers` does not apply in the queue. Progress counts every member's shapes.
- **Region tasks the panel does not offer** (geometry or labelmap types on a region) are left out of the queue and the tour, as WP-55 left them out of the panel.

**Follow-ups**

- Opening a queued series does not select the shape still missing an answer; it is marked (WP-55's dot) but the reader selects it.
- Review mode shows region answers only under reviewable parents (submitted, proposal, accepted, rejected): a processor's answer on a reader's draft box shows in annotate mode only. Region answers on processors' own shapes come with WP-60 (proposals and shapes in annotate mode).

**Gotchas**

- The region field's radios repeat in a proposal's read-only answer under the same `task-<id>` block: E2E locators take `.first()` for the reader's own field.
- E2E: a crosshair click on an axial plane already through z = 0 can nudge it a slice away; `region-tasks.spec.ts`'s `drawBox` only moves the plane when it is off the centre.
