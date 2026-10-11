# WP-109 · Landing page redesign

- **Status:** todo
- **Phase:** 2, unified (owner, 11 October 2026)
- **Depends on:** WP-108
- **Spec:** §15 (landing site); `apps/landing`, WP-35

## Goal

A beautiful landing page with strong visuals that explains the platform at a glance, replacing today's mostly-text page (`apps/landing/src/pages/index.astro`, one screenshot).

## Scope

- Use the frontend-design skill for a distinctive visual direction consistent with the design system's tokens and both themes.
- Hero with a strong visual and clear calls to action ("Request a project", "Sign in" to `YGG_APP_URL`); the institution name when the installation sets one; "Developed by AImageLab".
- A visual explanation of the privacy model: an animated or illustrated "de-identified and encrypted in your browser" flow (SVG, no heavy video).
- A modality gallery with real-looking renders made from synthetic or public data (CT in 3D and MPR, MRI grid, photos, and the modalities later WPs add); a short product tour with screenshots or short loops of the workspace, annotation, processors and export (captured from the E2E stack, never real patient data).
- How it works, open source, how to cite, team: kept, restyled.
- Performance (Lighthouse), accessibility (axe, both themes, phone width), no third-party trackers; the link checker passes.

## Acceptance

- `pnpm --filter @yggdrasil/landing test` and its a11y run pass; Lighthouse performance and accessibility ≥ 90 on the home page.
- Screenshots of the new page in both themes and at phone width in the PR.
- `make check` is green.

## Handoff notes

(to fill in)
