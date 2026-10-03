# WP-34 · In-page guides

- **Status:** todo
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

_To be written by the session that executes this WP._
