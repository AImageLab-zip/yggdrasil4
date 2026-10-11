# WP-81 · Multiple annotators per item

- **Status:** todo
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

(to fill in)
