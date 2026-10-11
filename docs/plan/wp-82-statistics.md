# WP-82 · Dataset and annotation statistics page

- **Status:** todo
- **Phase:** 2 (item 23, [later-phases.md](later-phases.md))
- **Depends on:** WP-81
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 23 and the owner's decisions there first)

## Goal

A project page shows the dataset's figures and the annotations' figures, computed live in the browser, with inter-annotator agreement and per-annotator statistics.

## Scope

- Dataset figures: patients, studies, series and images by site, modality and timepoint; progress per task.
- Agreement, computed in the browser from decrypted data (the server never sees answers): Cohen's kappa for pairs, Fleiss' kappa and Krippendorff's alpha for more annotators, ICC for numbers, Dice and IoU for masks and shapes; with the number of items each figure rests on.
- Per-annotator figures: items done, label distribution, agreement with each other annotator and with consensus.
- Filters (site, modality, task, annotator, date); charts with "Show as table"; work in a Web Worker with progress for large projects; nothing computed is stored server-side.

## Out of scope

Server-side analytics.

## Acceptance

- Unit tests of every metric against reference values (e.g. scikit-learn / irr results).
- E2E: the page shows kappa for a seeded two-annotator task; axe passes.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
