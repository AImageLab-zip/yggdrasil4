# WP-34 · In-page guides

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-16, WP-22, WP-26, WP-27, WP-28
- **Spec:** §11 (step 8, live preview), §12 (in-page guides); `docs/architecture.md` §10

## Goal

Step-by-step walkthroughs generated from data, plus the onboarding aids. Guides speak the project's language ("Segment the tumour core with the brush (B)").

## Inputs from earlier WPs

- Every component spreads `data-guide` onto its root; `guide-amber` and the `focus-ring` utility exist in `packages/ui` (WP-06). The shell, wizard, upload and task panel set anchors (WP-15–WP-28).
- Manifest `guides` holds `intro` and per-task guideline texts, plain or `EncryptedText` (WP-01); labels and options carry their own `guideline`.
- Messages go through FormatJS with explicit namespaced IDs (`CLAUDE.md`).
- Example images in guideline cards are deferred to Phase 2 (`docs/architecture.md` §15, deviation 8).

## Scope

- **Driver.js** integration, styled with a `GuideHighlight` component (`guide-amber`) in `packages/ui`.
- **Tour JSON schema:** steps point at `data-guide` anchors and use i18n message IDs (or manifest text for generated steps).
- **Guide button** on every page.
- **Generated tours:** built from the manifest, per task and tool.
- **First-run tours** per role, and a "what's new" mechanism for after upgrades.
- **Empty states** that explain the next action (`EmptyState` in `packages/ui`).
- **Per-label guideline cards** (text).
- **Wizard guides step and live preview** of the generated upload form and task panel.

## Out of scope

Translations (Phase 3) and example images (Phase 2).

## Acceptance

- A test asserts that every tour step resolves to an existing anchor.
- Snapshot tests for tours generated from the starter templates.
- `make check` is green.

## Handoff notes

**What exists**

- **Contract:** `specs/guides/tour-v1.schema.json` (`urn:ygg:schema:guides:tour:1`, a minor addition noted under "Unreleased" in `specs/README.md`): a tour is an ID and steps; a step names a `data-guide` anchor, optionally `within` another anchor (anchors that repeat, such as a label ID in two tasks), an optional title, paragraphs and a popover side/alignment. A text is a catalog message ID with string or number values, or a project's own text. Fixtures in `specs/fixtures/guides/tour-v1/`.
- **`@yggdrasil/ui`:**
  - `GuideHighlight` (controlled: `steps`, `labels`, `onClose`), `startGuide`, `guideElement`, `presentSteps`, `escapeHtml` (`components/GuideHighlight.tsx`). Driver.js 1.9.0 (MIT, `catalog:`). Steps whose element is missing or hidden are skipped; text is escaped (Driver.js uses `innerHTML`); the highlighted control is not clickable; focus is trapped in the popover and returns; Escape closes; an untitled popover is named by `labels.name`. Styles at the end of `styles.css` (guide-amber ring, popover on the tokens). Gallery entries for it and `EmptyState`.
  - `EmptyState` (`title`, `description`, `icon`, `action`, `size: compact | page`, `role="status"`).
- **`@yggdrasil/plugin-api`:** `AnnotationTypePlugin.guidelines` (`Guidelines`: `items(config)`, `withGuideline(config, id, text)`; `GuidelineItem`) and `itemGuidelines(key)`. Classification single/multi (`options`), ordinal (`scale`), geometry point/box/polygon and the labelmap (`labels`) declare it.
- **`apps/web/src/guides/`:**
  - `tours/*.json` (30 built-in tours: app fallback, projects, project, members, processors, devices, passkeys, security, sign-in, request, unlock, key setup, the nine setup steps, eight console pages, `whats-new.guides`), loaded by `tours.ts` (`TOURS`, `TourId`); their texts in `messages.ts` (`TOUR_MESSAGES`, `guideMessages`, `progressMessage`).
  - `generate.ts` (pure): `workspaceTour` (intro from `guides.intro`, the zones, the tasks on screen with their keys, labels, task and item guidelines, submit, queue, review, focus, guide), `uploadTour` (entries with formats and sequences, pseudonym, mapping, form fields, timepoints, required series, assignment, review, start), `taskSteps`, `projectRoleStep`. Shapes and labelmaps get a step per label (`within` the task); the tool key goes to the first task it arms, as the panel binds it. Robust to drafts whose configs a type cannot read.
  - `resolve.ts` (`resolveTour`, `tourText`, `guideLabels`, `concatTours`), `hooks.ts` (`useTourOptions`), `store.ts` (seen state in localStorage `ygg-guides:<user id>`), `whatsNew.ts` (`WHATS_NEW`, append-only).
  - `GuideContext.tsx`: `GuideProvider` (in the root route, so signed-out pages have it too), `usePageGuide(tour, firstRun?)`, `useStartGuide`, `GuideButton`, `GuideOffer`. A route change ends a running tour.
  - `GuidelineCards.tsx` (`GuidelineCards`, `guidelineItems`): the task's guideline and the cards of its items, collapsed under "Guidelines (n)".
- **Pages:** every page registers a tour; first-run keys `projects`, `project.<role>`, `workspace.<role>`, `upload`, `setup`, `console`. The Guide button is in the app header, the workspace top bar (`WorkspaceShell.onGuide`, so it no longer opens the cheat sheet) and the sign-in and request pages' footers; the offer sits next to it.
- **Task panel:** `AnnotateSection` takes `guidelines` (`manifest.guides.tasks`) and shows `GuidelineCards` under each task.
- **Wizard:** `GuidesStep.tsx` replaces the placeholder (`PlaceholderStep.tsx` and `PLACEHOLDER_STEPS` are gone): the introduction (`guides.intro`), a guideline per option, level or label (written into the task config through `guidelines.withGuideline`), the generated workspace and upload walkthroughs, and a live preview (tabs) of the upload form (entries, formats, sequences, pseudonym, clinical form, timepoints, required series) and of the task panel (sections per level and modality entry, form tasks answerable, drawn tasks with their labels and key, guideline cards).
- **Empty states** (`EmptyState`, each saying what comes next): projects list (with "Request a project"), worklist, open item, no tasks, empty queue, review mode, processors, jobs, passkeys, and the wizard's modalities, tasks and processor entries.
- **Keys:** `annotate/keys.ts` holds `TOOL_KEYS`, `MODE_KEYS`, `INTERPOLATE_KEY`, `NEXT_KEY`, shared by the panel and the generator.
- **Seed:** `scripts/seed/manifest.json` gains `guides.intro`, a guideline for `finding` and for its `lesion` option, and one for the `lesion-centre` label (published as the next version by `make seed`).
- **New guide anchors:** `guide-button` (app header and signed-out footers), `guide-offer`, `guide-offer-take`, `guide-offer-dismiss`, `guidelines`, `guidelines-toggle`, `guideline-cards`, `guideline-task`, `guideline-<item id>`, `guides-intro`, `guides-guidelines`, `guides-task-<task id>`, `guides-walkthroughs`, `guides-tour-workspace`, `guides-tour-upload`, `guides-step`, `guides-preview`, `guides-preview-tab-upload|tasks`, `guides-preview-upload`, `guides-preview-tasks`, `preview-task-<task id>`, `projects-empty`, `projects-request`, `worklist-empty`, `no-item`, `review-empty`, `processors-empty`, `jobs-empty`, `passkeys-empty`, `tasks-empty`, `modalities-empty`, `processor-entries-empty`.
- **Docs:** `docs/architecture.md` §10 "In-page guides"; `CLAUDE.md` gains the "Every page has a guide" invariant. Separate commit: the WP-31 on-upload decision recorded in §12 and in WP-31's follow-ups (no behaviour change).

**Verification**

- `make check`: green. pytest 798 passed, 1 skipped; Vitest web 298 (new: `guides/tours.test.ts` 118, `guides/generate.test.ts` 13 with 8 snapshots, `guides/GuideContext.test.tsx` 6), ui 47 (new `tests/guides.test.tsx` 6), plugin-api 31 (new `tests/guidelines.test.ts` 2), specs 308; every other suite unchanged. `make gen`: no drift.
- **Acceptance:**
  - "Every tour step resolves to an existing anchor": `tours.test.ts` scans the app, `packages/{ui,viewer-shell,cornerstone}` and the plugins for `data-guide` and `guide` props (literals, literals inside expressions, template literals as patterns) and checks every anchor and `within` of the 30 built-in tours and of the tours generated from the four starter templates; it also validates each against the schema and checks each message ID. In the browser, `e2e/projects.spec.ts` "guides: …" walks the projects, project and workspace tours to their end and checks each step highlights an element.
  - Snapshots of the workspace and upload tours of the four starter templates (`__snapshots__/generate.test.ts.snap`), in English.
- **E2E** (`CI=1 pnpm exec playwright test --retries 0`): the final code ran the whole suite once: 51 passed, 2 failed on timing (`console.spec.ts` "deleting a project…", whose 5 s toast had expired while the 300-project admin table rendered, and `wizard.spec.ts` "a shell becomes an active project…", a 30 s timeout); both then passed on their own (`e2e/wizard.spec.ts e2e/console.spec.ts`: 8/8), and `e2e/projects.spec.ts e2e/console.spec.ts` passed 16/16. Earlier whole-suite runs of this branch failed different tests by timeouts or Vite reloads (files edited during the run); every test passed in some run of the final code. New: the guides test (first-run offer, taking it, the popover named "Guide", axe with a popover open, the role step, the workspace tour in the seed's words, guideline cards) and, in `wizard-structure.spec.ts`, the guides step (generated walkthroughs, a label guideline written into the config and shown as a card in the preview, axe).

**Decisions and deviations**

- **First-run tours are offered, not started:** "New here? Take the tour" next to the Guide button, once per page key and account on a device. Starting a modal walkthrough at load moves focus unasked and covers the page. Recorded in architecture §10.
- **Seen state in localStorage**, per account and device (tour keys and a "what's new" ID; no project or patient data). A server-side preference would follow the account; there is no API for it.
- **The tour schema is a public contract in `specs/`** (minor addition), for the standalone validators and so translators and tools can read tours.
- **One tour per page, filtered by the DOM:** steps whose element is absent are skipped, so roles and page states need no separate tours; the project page's tour starts with a step on the reader's role, and the workspace's covers the tasks on screen.
- **Task guidelines stay in the tasks step** (WP-16's decision); the guides step edits the introduction and the per-item guidelines, which no step edited before.
- **Live previews live in the guides step** (spec §11 asks for them alongside every step; the structure step keeps its form preview).
- **Empty-state texts changed:** "You are not a member of any project yet." and "Nothing open." are now titles with a separate next-step description; the queue test now matches the title with `toContainText`. `projects.spec.ts`'s first test got 60 s (six axe passes).

**Follow-ups**

- Translations of the catalog and tours (Phase 3); example images on guideline cards (Phase 2, architecture §15 deviation 8).
- Region-level tasks are not in the generated workspace tour, because the panel does not show them yet (open since WP-26).
- Seen state does not follow the account across devices; move it to a server-side preference if that matters.
- Append to `WHATS_NEW` (with a tour in `guides/tours/whats-new.<id>.json`) when a release changes what members see.
- The upload tour's steps for pseudonyms, forms and assignment appear only once files are scanned (their elements do not exist before), so the first press of Guide on an empty upload page shows the drop area, mapping import and review only.
- Spec §11's preview "of the viewer" is a task-panel preview; there is no viewer preview without data.

**Gotchas**

- `usePageGuide` needs a tour whose identity is stable (a `TOURS` entry or a memoized value), or it re-registers on every render.
- Driver.js writes popover text with `innerHTML`: always go through `startGuide`/`GuideHighlight`, which escape. Its hidden title element keeps the placeholder "Popover Title".
- jsdom has no layout, so `getClientRects()` is empty and every step is "hidden": tests stub it (see `tests/guides.test.tsx`).
- The anchor scan sees `data-guide="…"`, `data-guide={…}` (literals and template literals) and `guide=` props; an anchor built in a variable elsewhere is invisible to it, so tours should only name anchors written in one of those forms.
- Do not edit files under Vite's watch (`apps/web/src`, workspace packages) while the E2E suite runs: the reloads fail unrelated tests.
- The local `ygg_e2e` database keeps every run's projects; after many runs the console's projects table renders slowly enough to make toast checks flaky locally.
