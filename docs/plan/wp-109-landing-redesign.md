# WP-109 · Landing page redesign

- **Status:** done-with-followups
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

**What exists now**

- **Landing page** (`apps/landing/src/pages/index.astro`, `layouts/Landing.astro`, `components/Section.astro`): hero (lockup, headline, "Request a project", "Sign in" to `YGG_APP_URL`, "Self-host it", the institution when `YGG_INSTITUTION_NAME` is set, "Developed by AImageLab", the pre-release notice, the workspace on a contrast CT with a processor's liver proposal, bleeding to the window's edge on wide screens); the privacy model as a diagram (`components/PrivacyFlow.astro`: one CT file on your computer, in your browser with the tags PS3.15 replaces, empties or removes and the image encrypted, and on the server as ciphertext plus what it can read), with the guarantees and the honest limits (exports included); how it works as five steps, each with a picture of the app (upload review, brain MRI, photo outline, processors, export; the last two in the reader's theme); modalities and annotation types on a dark band (`data-theme="dark"`, the image canvas) with a gallery (CT in three planes, volume rendering, four-sequence brain MRI, clinical photo); use it (request here, or run your own); open source; how to cite; team, partners and sponsors (unchanged data, restyled). The header has Sign in; the footer says "Developed by AImageLab". No script of its own: the diagram plays with CSS scroll-driven animations (`animation-timeline: view()`) where supported and when motion is welcome, and shows its end state otherwise. Display type is IBM Plex Sans above the design system's 32 px (`.display`, `.heading`, `.lede` in `styles/landing.css`, landing only).
- **Pictures** (`apps/landing/src/assets/screenshots/*.webp`, full size and `-800`): written by `apps/web/e2e/landing-screenshots.spec.ts` (opt-in, `YGG_LANDING_SCREENSHOT=1`; replaces `landing-screenshot.spec.ts` and `public/screenshots/viewer.jpg`). It creates a fresh project on the E2E stack (title set to "Showcase: synthetic anatomy" by SQL, as an operator could), uploads the CT and the brain MRI through the real ingest, the photo and its outline through the API, has a registered processor propose a liver and lesion labelmap, registers this server's export worker, and captures the workspace (CT MPR with crosshairs on the lesion, mpr-3d, the hanging protocol, the photo), the processors and export pages in both themes, and crops for the gallery. `components/Shot.astro` serves them as `astro:assets` imports (hashed `/_astro/` files) with `srcset`/`sizes`, a light/dark pair through `<picture>`.
- **Synthetic anatomy** (`scripts/seed/anatomy.ts`, tested in `anatomy.test.ts`): a contrast chest and upper abdomen CT (256 × 256 × 128, 1.6 mm, 3 mm slices: body layers, lungs with vessels, heart and great vessels, liver with a hypodense lesion, spleen, stomach, kidneys, bowel, spine, ribs, sternum, clavicles, scapulae, the table), `chestSegment` (what a liver segmentation finds), a brain MRI in four sequences (192 × 192 × 36: cortex with radial sulci, ventricles, deep grey matter, cerebellum, orbits, an enhancing tumour with oedema; Rician noise and coil shading) and a 1200 × 900 photo of a pigmented lesion with `lesionOutline`. Seeded noise only: the same call gives the same pixels. `ctSeries` gained `spacing`, `thickness` and `window` options (defaults unchanged).
- **Settings:** `YGG_INSTITUTION_NAME` is also a build setting of the landing site (`src/config.ts` `institutionName`; web image build argument and `deploy/compose.yml` build arg, documented in `.env.example` and the install guide).
- **Checks:** the link checker follows every `srcset` candidate; the axe run adds dark at phone width and fails a page that scrolls sideways; `FreshProject.createSeries` takes optional study and series metadata.

**Commands**

- `YGG_LANDING_SCREENSHOT=1 pnpm --filter @yggdrasil/web exec playwright test landing-screenshots` (after `make dev-up`; about 3 minutes; needs ImageMagick 7's `magick` with WebP) rewrites `apps/landing/src/assets/screenshots/`. Commit the pictures it writes; review them by eye first.

**Verification**

- `make check`: green (lint, typecheck, every Vitest suite including `scripts/seed/anatomy.test.ts`, pytest 1501 passed, 8 skipped; the landing build and link checker: 727 links in 12 pages, none broken).
- `pnpm --filter @yggdrasil/landing a11y`: 12 pages × 4 variants (light, dark, phone, phone dark), no axe violations and no sideways scroll.
- Lighthouse 13.4.1 on the built home page (served by a plain static server, no compression), twice each: mobile performance 97, accessibility 100, best practices 100, SEO 100 (LCP 2.4 s, CLS 0, TBT 0); desktop 100 in all four (LCP 0.6 s, CLS 0). A first run scored 92 on mobile with CLS 0.12 (the hero's text moving on the font swap); preloading Plex Sans 400 and 600 fixed it.
- The screenshot spec passed on the E2E stack (2 passed: the seed and the pictures); every picture and the page in both themes and at 390 px were checked by eye. `make e2e` was not run locally (CI's E2E job runs it: `fresh.ts` gained an optional argument only).

**Deviations and decisions**

- **Synthetic, not public, data:** the pictures use generated anatomy rather than a public dataset, so nothing is downloaded and the pictures are reproducible from the repository. They look like their modalities at landing-page sizes, not like real scans up close (the 3 mm CT slices show in sagittal and coronal views, and the brain's sulci are a noise pattern).
- **No X-ray picture:** the gallery shows the modalities the WP names (CT in 3D and MPR, MRI grid, photos). A radiograph projected from the synthetic CT looked artificial and was dropped; 2D radiographs are listed in text.
- **Spec §16 section order:** privacy comes right after the hero (it is the reason to use Yggdrasil), then how it works, then modalities; the request form stays in the app (`/request`), as since WP-33b.
- **The hero says "de-identified"**, not "anonymized", as since WP-35.
- **Project title by SQL** in the spec (`operatorSql`), so the pictures show "Showcase: synthetic anatomy" rather than the E2E naming; the header (which names the test account and the E2E institution) is cropped out of the page pictures.

**Follow-ups**

- When later WPs add modalities (video, ultrasound, pathology…), add them to `landing-screenshots.spec.ts` and the gallery (`modalityShots` in `index.astro`).
- The volume rendering tile is 496 px wide (a quarter of the 1600 × 1000 viewport, rendered in SwiftShader); a larger capture would need a bigger viewport or the 3D view maximised.
- Optionally, a real public CT (for example the TotalSegmentator sample, `YGG_TOTALSEG_CT`) for the hero, if the owner prefers real anatomy over synthetic.

**Gotchas**

- `Shot.astro` imports every file in `src/assets/screenshots/` (an eager glob), so an unused picture still ships: delete what the page no longer shows.
- A press near a crosshair reference line drags the line instead of moving the crosshairs: the spec clicks away from them (first coronal, then axial).
- The volume rendering reloads the whole series and takes minutes in SwiftShader; the spec waits up to 5 minutes for `data-loaded`.
- The scroll-driven animation only runs where `animation-timeline` is supported (Chromium today); elsewhere, and with reduced motion, the diagram shows its end state.

