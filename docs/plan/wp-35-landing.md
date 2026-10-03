# WP-35 · Landing page and docs site

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-06, WP-33b
- **Spec:** §16 (landing page sections, sponsors, governance), §17 (attribution)

## Goal

A static landing page and documentation site, with no tracking.

## Inputs from earlier WPs

- Brand assets: `docs/brand/` (logo and lockup drawn from the §17 text; reconcile with the brand board once it is shared) and the tokens and fonts in `packages/ui` (WP-06).
- The request form is the SPA route `/request` (WP-33b, `docs/architecture.md` §15 deviation 6).
- Contracts to index: `specs/README.md`, `specs/ygg1/README.md`, `specs/processor/api-v1.md`, `specs/geometry/volume-v1.md`.

## Scope

- **`apps/landing`** (Astro + Starlight).
- **Landing sections** per §16:
  - hero with a real viewer screenshot and two buttons, "Request a hosted project" (links to the SPA `/request` route) and "Self-host it";
  - how it works;
  - a grid of modalities and annotation types;
  - the privacy model in plain language, including the honest limits;
  - open source;
  - publications and how to cite;
  - team, partners, sponsors and funding (confirmed funders only);
  - footer: docs, status, security policy, privacy notice.
- **Docs:** install guide (Compose), privacy and security model, specs index, processor SDK quickstart.
- **Repository files:** `CITATION.cff` at the root, and `/.well-known/security.txt`.
- The "Yggdrasil by AImageLab" lockup appears in the header, hero and footer.

## Out of scope

Hosted analytics (only a self-hosted, cookie-free tool, and only later if needed).

## Acceptance

- `pnpm --filter @yggdrasil/landing build` passes.
- axe reports zero violations; the link checker passes.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
