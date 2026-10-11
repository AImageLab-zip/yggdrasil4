# WP-81 · Multiple annotators per item

- **Status:** done-with-followups
- **Phase:** 2 (item 5, [later-phases.md](later-phases.md))
- **Depends on:** WP-109
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 5 and the owner's decisions there first)

## Goal

A task can ask for several annotators per item; each annotator's answer is kept as their own opinion, side by side; review is optional; consensus is a derived view.

## Scope

- Manifest: a task's annotators per item (the existing "Readers per item" made real), and how items are assigned (any member until full, or assigned lists).
- Annotations: one per annotator per item and task, never overwritten by another's; the worklist and "Next item" count an item done when it has its annotators; an annotator does not see the others' answers until they submit (configurable), so opinions stay independent.
- Viewing opinions: a panel listing each annotator's answer (choices, shapes, masks overlaid with per-annotator colours) for members allowed to see them.
- Consensus as a derived view: majority vote for choices, STAPLE (or mean/majority) for masks, an adjudicator's pick; stored as its own annotation with its inputs named, never replacing them.
- Review stays possible on any opinion; export carries every opinion and the consensus (native export, tables).

## Out of scope

Statistics (WP-82); snapshots (WP-96).

## Acceptance

- E2E: two annotators answer the same item independently; a third member sees both opinions and a consensus; export contains all three.
- Unit tests for the consensus rules.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists now** (architecture §19 is the design record)

- **Contracts (specs 1.6.0, additive):** `common/v1` `ConsensusRule`; manifest task `assignment` (`open` | `assigned`), `independent` (default true) and `consensus` (rule override); envelope `consensus` (a consensus's rule). `export/native-v1.md`: annotation documents carry `consensus`; task tables gain `consensus` and `derived_from` after `reader`.
- **API** (`apps/api/src/ygg_api/annotations/`, migration `0030`):
  - `annotations.consensus` (plaintext rule, spec §4). Reviewers create a consensus with `consensus` in the create body and `provenance.derivedFrom` naming live, non-draft, non-consensus annotations of the same task and target (`service.check_consensus_inputs`, 422 `consensus-inputs`); one live consensus per task and target (`uq_annotations_consensus`, 409 `consensus-exists`); any reviewer revises, submits or deletes it (`_author_only`, 403 `not-reviewer`). The user reader index, progress (`by_status`, `completed`, `mine`), the queue and region parents leave consensus rows out.
  - `independence.py`: list, get and revisions hide other users' annotations of an independent task on a target from callers with `annotations.write` and without `annotations.review` until they have a submitted or accepted annotation of it there (get answers 404).
  - `assignments.py`: table `task_assignments`, `GET /v1/projects/{id}/assignments` (`project.read`), `PUT /v1/projects/{id}/assignments/{task}` (`manifest.edit`; members who annotate only, 422 `not-an-annotator`; unknown task 404 `unknown-task`; audit `task.assign`). Creating an annotation of an `assigned` task needs an assignment (403 `not-assigned`), and the queue offers such a task only to its assignees. Authz sweep gates added.
  - The processor and export lease envelopes carry `consensus`.
- **Export worker** (SDK): annotation documents gain `consensus`; task tables `consensus` and `derived_from`.
- **Consensus rules** (`packages/plugin-api/src/consensus.ts`): `majorityVote`, `majoritySubset`, `median`, `mean`, `majorityMask`, `staple` (binary EM), `stapleMask` (per label); `AnnotationTypePlugin.consensus(bodies, rule, config)` implemented by single, multi, boolean and ordinal choices and numbers (free text and shapes have none: adjudicator only).
- **Web** (`apps/web/src/annotate/`):
  - `consensus.ts`: opinions, the recorded consensus, its rule (task, else type's `aggregation`, else `adjudicator`), up-to-dateness, reader colours (label palette in order of first appearance), answer and mask consensus (`maskConsensus` maps each reader's segment values to the task's labels, combines, writes a NIfTI and a derived asset), `recordConsensus`.
  - `ConsensusCard.tsx` in review mode under each multi-reader task's opinions (not geometry tasks): the recorded consensus (status, rule, "From …" its inputs, out-of-date warning, its own Accept/Reject), the consensus the opinions give now, "Record consensus" / "Update consensus" (reviewers); `OpinionPick` ("Use as consensus") on each opinion (adjudicator's pick; replaces a consensus of another rule).
  - Review mode: each opinion of a multi-reader task has its reader's colour; the viewers draw others' shapes (review) and shown masks in reader colours. Annotators and viewers get the mode toggle as "Opinions" when the manifest has a multi-reader task (read-only; the server decides what they see). The reviewer's own consensus is never taken as their reading (`TaskPanel` `mine`, `isMine`, shapes and masks `own`).
  - `Assignments.tsx` on the Members page: per `assigned` task, the annotators as checkboxes, each change sent at once.
  - Wizard Tasks step: "Who annotates", "Consensus" (readers > 1) and "Independent readers" (readers > 1).
  - Guides: Members tour step `assignments`, Tasks step `task-assignment`, the workspace tour's mode step mentions opinions when a task has several readers, and a "what's new" entry `readers`.

**Verification**

- `make check`: green (lint, typecheck, every Vitest suite, pytest 1512 passed and 8 skipped).
- `make e2e`: 156 passed, 3 skipped (opt-in), 1 failed and the 2 serial tests after it did not run: `projects.spec.ts`'s workspace tour opened before the task panel had decrypted (a race the suite's load exposed; it passed alone twice). The spec now waits for the series' task section before opening the guide, and `projects.spec.ts` then passed in full (15).
- `pnpm --filter @yggdrasil/web e2e multi-annotator --project chromium`: 5 passed (two annotators answer independently, the second sees nothing before submitting, Opinions mode; an admin sees both opinions, records the majority-vote consensus naming both, with axe; the export holds the two opinions and the consensus, document `consensus` and `derivedFrom`, table `consensus` column; assignments on the Members page, with axe).
- Unit tests: `packages/plugin-api/tests/consensus.test.ts`, the types' `consensus` in the classification and value plugins, `apps/web/src/annotate/consensus.test.ts` (opinions, rules, up-to-date, colours, mask consensus by vote and STAPLE through the NIfTI writer); API `apps/api/tests/test_multi_annotator.py`; SDK `test_export_formats.py`.

**Deviations and decisions**

- **Independence is a server filter**, not cryptography (every member holds the epoch keys): stated in architecture §19. Viewers (no `annotations.write`) see every opinion.
- **Existing tests opt out of independence**: `test_annotations.py`'s tasks set `independent: false`, since they predate it.
- **Assignment lists live in a table, per task** (not per item, not in the manifest): the WP's "assigned lists" read as the members who annotate a task; each item still takes `readers` of them. Per-item assignment lists were not built.
- **The worklist** keeps its upload-completion status (patients' plaintext completion flags); "done when it has its annotators" is what the queue and the progress bars count. A per-item annotation status in the worklist would need a per-patient progress endpoint (follow-up).
- **Geometry tasks** get no consensus card (types' `aggregation: "none"`); an adjudicator's pick of shapes is a follow-up.

**Follow-ups**

- Worklist status by readers per item (above).
- Consensus of shapes (pick, or a box/point mean) and of region-level tasks.
- A mask consensus is computed on the opinions the reviewer can open; very large volumes run STAPLE on the main thread (move to a worker if it shows).
- Statistics and agreement (WP-82) can reuse `opinionsOf`, `readerColours` and `consensusOf`.

**Gotchas**

- A consensus's rule cannot change: the card deletes the old consensus and creates one under the new rule.
- Revising an accepted consensus is refused (accepted is final); the card then says so and offers nothing.
- `updatedSince` lists may miss rows that became visible after the caller submitted (independence); the task panel lists by patient without it.
