# WP-56 · Region-level tasks II: queue, review, proposals and tour

- **Status:** todo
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

*Written by the session that executes this WP.*
