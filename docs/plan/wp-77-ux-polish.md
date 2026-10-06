# WP-77 · UX polish: guide state, upload tour, design-system components

- **Status:** todo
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

*Written by the session that executes this WP.*
