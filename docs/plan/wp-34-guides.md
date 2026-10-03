# WP-34 · In-page guides

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-16, WP-22, WP-26, WP-27, WP-28
- **Spec:** §11 (step 8, live preview), §12 (in-page guides)

## Goal

Step-by-step walkthroughs generated from data, plus the onboarding aids. Guides speak the project's language ("Segment the tumour core with the brush (B)").

## Scope

- **Driver.js** integration, styled with `GuideHighlight` (`guide-amber`).
- **Tour JSON schema:** steps point at `data-guide` anchors and use i18n message IDs.
- **Guide button** on every page.
- **Generated tours:** built from the manifest, per task and tool.
- **First-run tours** per role, and a "what's new" mechanism for after upgrades.
- **Empty states** that explain the next action.
- **Per-label guideline cards:** text, plus example images stored as encrypted assets.
- **Wizard live preview** of the generated upload form and task panel.

## Out of scope

Translations (Phase 3).

## Acceptance

- A test asserts that every tour step resolves to an existing anchor.
- Snapshot tests for tours generated from the starter templates.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
