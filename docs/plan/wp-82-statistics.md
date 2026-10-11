# WP-82 · Dataset and annotation statistics page

- **Status:** done-with-followups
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

**What exists now** (architecture §20 is the design record)

- **Plugin API:** `AnnotationTypePlugin.agreement` (`Agreement`, `AgreementScale`, `AgreementCategory` in `@yggdrasil/plugin-api`): the scale (`nominal`, `ordinal`, `interval`, `set`), a body's value and the categories in order. Implemented by single choice and yes/no (nominal; yes/no's categories are catalog messages, `messages` now exported from the classification inputs), ordinal scale (ordinal), multiple choice (set) and number (interval). Free text has none; shapes and masks are compared by the host through their `shape` and `labelmap` tools.
- **Web** (`apps/web/src/stats/`):
  - `metrics.ts`: Cohen's kappa, Fleiss' kappa (differing reader counts per item), Krippendorff's alpha (nominal, ordinal, interval; missing values), ICC(1,1)/(2,1)/(3,1) of a complete table, the one-way ICC(1,1) of unbalanced items, Dice, IoU, per-label mask overlaps.
  - `shapes.ts`: shapes flattened onto planes (frame or slice; a box spanning slices on each), a reader's shapes of a label as a union, sampled on a 256-cell grid.
  - `compute.ts`: `computeStats(input, filters, progress)`, pure: dataset counts (by site, modality, timepoint), per task progress, group and pair figures, each reader's items, label distribution and agreement with the consensus (recorded, else the task's rule).
  - `input.ts`: the worker's input from the opened manifest, the registry, the decrypted annotations and the project index. `load.ts`: every visible annotation, opened page by page with progress (`projectAnnotationsQuery`, keyed, so Lock clears it). `masks.ts`: on-request mask comparison (read, decrypt, map to the task's labels, overlaps in the worker).
  - `stats.worker.ts` + `client.ts` + `protocol.ts`: the statistics Web Worker (plain messages with progress; masks transferred).
  - `StatisticsView.tsx`, `charts.tsx` (`BarChart`: bars plus "Show as table"; reuses the console's `BarList` and `StatTile`), `pages/Statistics.tsx`, route `projects/$projectId/statistics` (every member with `data.read` once a manifest is published), a "Statistics" button on the project page.
  - Guides: tour `statistics` (`guides/tours/statistics.json`), project tour step `project-statistics`, "what's new" entry `statistics`.
- **No API change**: no new operation, so no authz sweep gate; the page reads the existing annotation, index, sites and members routes.

**Verification**

- `make check`: green (lint, typecheck, every Vitest suite, pytest 1512 passed and 8 skipped).
- Unit tests: `apps/web/src/stats/metrics.test.ts` against published reference values (Cohen's textbook 2 × 2 example κ = 0.4 and a three-category case; Fleiss 1971 as worked on Wikipedia, 0.2099; Krippendorff 2011's reliability data, nominal 0.743, ordinal 0.815, interval 0.849; Shrout and Fleiss 1979 table 2, ICC(1,1) 0.1657, ICC(2,1) 0.2898, ICC(3,1) 0.7148, from the paper's mean squares), Dice and IoU; `compute.test.ts` (dataset counts and filters, pairs, group, readers, consensus, set and interval tasks, shapes on planes, mask comparisons); `input.test.ts` (scales from the real types, opinions, consensus, proposals, masks); the classification and value types' `agreement`.
- E2E `apps/web/e2e/statistics.spec.ts`: two annotators grade three patients; the admin's page shows 3 patients by site (and its table view), done 3 of 3, Fleiss' kappa 0.33 over 3 items, the pair's Cohen's kappa 0.40 and 67 % equal answers, both annotators' rows, axe clean; the annotator filter narrows the rows (axe again). The a11y sweep visits the new route.
- `make e2e`: 159 passed, 3 skipped (opt-in), 1 failed: `region-tasks.spec.ts` (d) timed out waiting for the unlock prompt in the autosave matrix (no statistics code on that path); `region-tasks.spec.ts` then passed in full alone (9). `statistics.spec.ts` and the a11y sweep (with the new route) passed in the suite.

**Deviations and decisions**

- **ICC model**: for the group, ICC(2,1) (two-way random, absolute agreement) when every shared item has the same readers, else the one-way ICC(1,1), since with `open` assignment different readers rate different items; pairs use ICC(2,1). The page names the model.
- **Fleiss' kappa with differing reader counts** uses each item's own count (equal counts give Fleiss' formula); Krippendorff's alpha is the measure that handles missing readings by design and is shown beside it.
- **Mask agreement is on request** (each mask is an encrypted asset to download and decrypt); mask "with consensus" uses recorded consensus masks only (no STAPLE recomputed for statistics).
- **The annotator filter** narrows each reader's rows and the pairs; group figures stay over every reader (a group of one has no agreement).
- **The modality filter** keeps the tasks bound to that modality entry (patient- and study-level tasks have none) and the annotations on its series.
- **Who sees the page**: every member with `data.read`; figures cover what the annotation routes show the caller (independent tasks hide others' answers from annotators until they submit, §19), and the page says so to such members. Without `usage.read` (non-admins) annotators are "Annotator n", the caller "You".

**Follow-ups**

- Weighted kappa (linear/quadratic) for ordinal scales, and confidence intervals, if the owner wants them.
- Shape agreement for points (distance) and per-shape matching (detection-style F1) are not built; shapes compare by area only.
- Region-level tasks show only their done count (the index holds no region targets).
- Very large projects load every annotation into page memory; a streamed, per-task load could follow if it shows.

**Gotchas**

- `getByRole("grid", { name })` matches substrings: "Annotators: Grade" also matches "Pairs of annotators: Grade" (use `exact: true`).
- The statistics worker receives its input once per change (`load`), then each filter change is only a `compute`; mask comparisons are added to the input and re-loaded.
