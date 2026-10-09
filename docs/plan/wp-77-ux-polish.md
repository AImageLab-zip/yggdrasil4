# WP-77 · UX polish: guide state, upload tour, design-system components

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: UX and accessibility)
- **Depends on:** after WP-54g (the last export WP)
- **Spec:** §12 (in-page guides, WCAG 2.2 AA), §17 (design system); `docs/architecture.md` §10

## Goal

Guides remember what a person has seen across devices, the upload tour explains the whole page, and the design system has the four components it still adds "when needed".

## Inputs from earlier WPs

- WP-34: a guide's "seen" state is kept per device (`localStorage`), not per account; on an empty upload page the tour skips the pseudonym, form and assignment steps, which appear only after scanning. Process: append to `WHATS_NEW` with a tour whenever a release changes what members see.
- WP-06, 13b: Slider, ComboBox, Popover and Tooltip are still "added when needed" in `@yggdrasil/ui`.

## Scope

- **Guide state per account:** store seen tours and the last `WHATS_NEW` entry per account (a small server-side preference, plaintext and listed in spec §4, or encrypted in the draft store; choose and record), with the device copy as a cache.
- **Upload tour:** on an empty upload page, show the later steps with an illustrative placeholder (or a demo scan of bundled synthetic files) so the tour can point at them.
- **Components:** Slider, ComboBox, Popover and Tooltip in `@yggdrasil/ui` wrapping React Aria, in the gallery in both themes, with tests; replace ad hoc equivalents where the app already has them (brush size, threshold range, label pickers).
- **What's new:** an entry describing Phase 1b's visible changes (autosave, signed processor outputs, region tasks and the rest that landed), with its tour.

## Out of scope

Italian UI (Phase 3).

## Acceptance

- E2E: a tour marked seen in one browser context is not offered again in another context of the same account.
- E2E: the upload tour on an empty page reaches the pseudonym, form and assignment steps.
- `@yggdrasil/ui` tests for the four components; axe passes on the gallery in both themes; `tours.test.ts` passes.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Guide state per account** (decision: a plaintext server preference, listed in spec §4's user account row; the encrypted draft store is per device, so it could not follow the account):
  - API: `apps/api/src/ygg_api/auth/guides.py`, `GET /v1/me/guides` and `PATCH /v1/me/guides` (`me_get_guides`, `me_change_guides`, `CurrentAuth`, gates in `test_authz_sweep.py`): `{tours, news}`; a change adds keys (at most 50 per request, 200 per account, `^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*$`, `too-many-guides`) and replaces the entry ID; not audited (account setting). Columns `users.guide_tours` (`varchar(64)[]`) and `users.guide_news`, migration `0025`. Tests `apps/api/tests/test_guides.py`.
  - Web: `guides/store.ts` (`mergeGuideStates`, `guideChange`, `GuideRemote`, `serverGuides`); `GuideProvider` takes `remote` (tests pass a fake), waits for the server before offering, merges with the device copy (`ygg-guides:<user id>`, kept as the cache and the offline fallback) and sends what the server lacks; every offer taken or declined is sent at once. Passkey-less sessions use the device copy only.
- **Upload tour:** `useGuideRunning()` (`GuideContext.tsx`); `upload/ExamplePatient.tsx` (anchor `upload-example`) renders an example `PatientCard` on an empty upload page while the walkthrough runs: pseudonym `EX-0001`, the form, the first timepoint and one series per imaging entry (so the modality selector shows when there are several). The walkthrough resolves its steps after that render, so the steps reach `upload-pseudonym`, `upload-form`, `upload-timepoint`, `upload-series-modality`. The generated tour's drop step mentions the scan progress (`guide.upload.scan`) and a new step on `upload-resume` explains kept uploads (`guide.upload.kept`) — WP-71's follow-up.
- **`GuideHighlight`** removes Driver.js's `aria-haspopup`/`aria-expanded`/`aria-controls` from highlighted elements whose role does not allow them (axe `aria-allowed-attr` on a highlighted panel); Driver.js restores the originals when the step ends.
- **`@yggdrasil/ui`:** `Slider` (one value or a range, `unit`, `thumbLabels`, `description`), `ComboBox` (`SelectItem`s, `emptyText`), `Popover` + `PopoverTrigger` (non-modal dialog, `title` or `aria-label`), `Tooltip` (hover after 600 ms and keyboard focus, `pointer-events: none`). `IconButton` shows its label in a `Tooltip` (`noTooltip` to leave it out). Gallery sections for all four; `tests/controls.test.tsx` (each component, keyboard, axe, and the whole gallery under axe: both themes render side by side); `tokens.test.ts` checks the tooltip's inverted pair.
- **Replacements:** brush diameter and mask opacity are `Slider`s (`labelmap-size`, `labelmap-opacity`); the shape label picker (`shape-relabel`) is a `ComboBox` above eight labels and a `Select` below.
- **What's new:** `WHATS_NEW` entry `phase-1b` with `guides/tours/whats-new.phase-1b.json` (autosave; region tasks, shape editing, 2D masks, touch; uploads; signed processor outputs; exports; key changes; guides), anchored on `guide-button`.
- Docs: `docs/architecture.md` §10 (guide state, examples for tours, design-system controls), spec §4, privacy notice draft (the guide state among account data).

**Verification** (this session)

- `make check`: green (pytest 1320 passed / 8 skipped; web 460 + 1 skipped; ui 58; every other suite green).
- Acceptance, E2E (`e2e/projects.spec.ts`): "guides: a tour offered in one browser is not offered again in another of the account" (decline in one context, a second context of the same account is offered the project page's tour but not the projects page's) and "guides: the upload tour on an empty page shows an example patient for its later steps" (walks to `upload-pseudonym`, `upload-form`, `upload-timepoint`, `upload-series-modality`, axe with the walkthrough open, example gone after) both pass; ui tests for the four components and axe on the gallery pass; `tours.test.ts` passes. Touched specs (`labelmap`, `labelmap-2d`, `touch`, `golden-path`, `shape-editing`, `upload`) pass.
- `CI=1 make e2e`: 153 passed, 3 skipped (opt-in), none failed or flaky.

**Decisions and deviations**

- **The threshold / region-growing range stays two number fields:** either end may be empty and the panel does not know the image's value range, so a range slider has no track. The window/level slider of spec §17 is not added either (the viewers set window/level by dragging and presets).
- **Combo box only for long label lists:** a combo box keeps focus in its text box after a pick, which swallowed the workspace's keys (Escape, tool keys) in `shape-editing.spec.ts`; short lists keep the select.
- **No ad hoc popover existed** in the app (the viewer's dark Select uses React Aria's listbox popover, which is not a dialog); `Popover` is in the design system for the next WP that needs one. The two `title=` attributes on plain text (a session's user agent, an actor ID) stay: a tooltip needs a focusable control.
- **Flaky `projects.spec.ts` guides test:** the guides tests now run in contexts with `reducedMotion: "reduce"` (Driver.js then moves between steps without an animation the test raced), `walkGuide` waits for the step's text, and the tests reset the seeded account's server-side guide state first (`forgetGuides`, through `operatorSql`), which is now needed since the state outlives a browser context.

**Follow-ups**

- A unit test of the shape label combo box with more than eight labels (the component itself is tested in `@yggdrasil/ui`).
- Translations of the new tour texts (Phase 3).

**Gotchas**

- E2E tests that rely on a first-run or "what's new" offer of a seeded account must reset its state on the server (`forgetGuides` in `projects.spec.ts`): a new browser context no longer starts fresh.
- An example shown for a tour must render in the same commit as the walkthrough starts (it reads `useGuideRunning`), or its steps are skipped as absent.
- `IconButton` tooltips: tests that wait on keyboard focus may see a `role="tooltip"` element; it never intercepts clicks.
