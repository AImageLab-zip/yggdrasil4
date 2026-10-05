# WP-35 · Landing page and docs site

- **Status:** done-with-followups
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

**What exists** (`apps/landing`, package `@yggdrasil/landing`: Astro 7.3 + Starlight 0.42, static output)

- **Landing page** `src/pages/index.astro` with `layouts/Landing.astro` (header lockup, nav, "Request a hosted project"; footer lockup and links) and `components/Section.astro`. Sections per spec §16: hero (lockup, one sentence, the two buttons, a pre-release notice, the real viewer screenshot `public/screenshots/viewer.jpg`), how it works (Collect, View, Annotate, Process, Export marked "Planned"), modalities and annotation types (the MVP lists), the privacy model with the honest limits, request a hosted project (EU hosting in Italy, non-profit, best effort, the responsibility rule, what the form asks), open source, publications and how to cite (prints `CITATION.cff`), team, partners, sponsors and funding (`src/data/people.ts`). Tailwind through `@yggdrasil/ui/styles.css`; no client script at all.
- **Docs** (Starlight, `src/content/docs/docs/`, routes under `/docs/`): overview, install with Docker Compose (`install.mdx`), privacy and security model, specifications index (`specs.mdx`, links to every contract on the source host), processor SDK quickstart (`processor-sdk.mdx`). Also `/privacy/` (privacy notice of the website, `src/content/docs/privacy.md`) and `/security/` (`src/pages/security.astro`, renders the root `SECURITY.md` inside `StarlightPage`). Theme: `src/styles/docs.css` maps Starlight's variables onto the tokens; `DocsSiteTitle.astro` and `DocsFooter.astro` override Starlight's title and footer with the lockup and the shared `SiteFooterLinks.astro`.
- **Lockup** `src/components/Lockup.astro` draws `docs/brand/logo.svg` (Astro SVG component, colours forced to `currentColor`), so the mark keeps one source besides `Logo.tsx`. `/favicon.svg` serves the same file.
- **`/.well-known/security.txt`** (`src/pages/.well-known/security.txt.ts`): Contact, Expires (build time or `SOURCE_DATE_EPOCH` + 180 days), Preferred-Languages, Canonical, Policy.
- **`CITATION.cff`** at the root (CFF 1.2.0, title "Yggdrasil by AImageLab", the lab as the author entity, AGPL-3.0-only, no version or DOI yet).
- **Settings** (`src/config.ts`, read at build time): `YGG_SITE_URL` (default `http://localhost:4321`), `YGG_APP_URL` (default `http://localhost:5173`), `YGG_SOURCE_URL` (default as the web app), optional `YGG_STATUS_URL`, `YGG_SECURITY_CONTACT`.
- **Checks:** `scripts/check-links.ts` (jsdom over `dist/`: same-site links, assets and `#fragments` must exist; other links must be `https:`, not fetched) and `scripts/check-a11y.ts` (serves `dist/` on 127.0.0.1, axe WCAG 2.2 A/AA on every page, light, dark and 390 px). Workflow `.github/workflows/ci-landing.yml` runs Biome, `astro check`, build + links, and axe.
- **Screenshot:** `apps/web/e2e/landing-screenshot.spec.ts`, skipped unless `YGG_LANDING_SCREENSHOT=1`: signs Ada in on the E2E seed, opens the synthetic CT in the MPR workspace (dark, 1600×1000) and writes the JPEG.
- Shared changes: `@yggdrasil/ui` exports `./tokens.css` and `./fonts.css`; `biome.json` turns `noUnusedImports`/`noUnusedVariables` off for `*.astro` (Biome sees only the frontmatter); catalog adds `astro`, `@astrojs/starlight`, `@astrojs/markdown-remark`, `@astrojs/check`, `@types/jsdom`; `allowBuilds` denies esbuild's install script (its binary comes from an optional package).

**Commands**

- `pnpm --filter @yggdrasil/landing dev` (port 4321), `… build`, `… typecheck` (`astro check`, with TypeScript 6.0.3 pinned in the package), `… test` (build + link checker, part of `make check`), `… a11y` (axe; needs Playwright's Chromium).
- `YGG_LANDING_SCREENSHOT=1 pnpm --filter @yggdrasil/web exec playwright test landing-screenshot` refreshes the hero image (after `make dev-up`).

**Verification:** `pnpm --filter @yggdrasil/landing build` passes (9 pages); link checker: 382 links in 9 pages, none broken; axe: 9 pages × 3 variants (light, dark, phone), no violations (and it does report an injected `<img>` without `alt`); `astro check` 0 errors; `make check` green (pytest 798 passed, 1 skipped; all Vitest suites; the message catalog check). Screenshots of the landing page (light, dark, 390 px) and of docs pages in both themes were checked by eye.

**Deviations and decisions**

- **Hero wording:** the privacy line says "de-identified" where spec §16 says "anonymized": pixel content stays the uploader's responsibility (§7), so "anonymized" would overclaim.
- **No invented content:** no publications, partners, sponsors, funders or donation links are listed, because none is confirmed in the repository. Empty lists hide their blocks; "To sponsor the project, contact AImageLab" stands in for donation links. The team is the maintainers of `GOVERNANCE.md`.
- **CITATION.cff authors:** the lab as an entity, not individuals, until the maintainers choose the author list.
- **Status link:** omitted until `YGG_STATUS_URL` is set (no status page exists yet).
- **Install guide:** says plainly that the production Compose file, images and TLS proxy are not released yet, and documents what exists (services, `YGG_*` settings, `ygg-admin storage-bootstrap`/`migrate`/`create-superadmin`, backups, upgrades, running from source).
- **Privacy notice** covers this website only; the hosted service's notice comes with its terms of use (spec §18 open item).
- **Not in FormatJS:** the site is static English content outside the app (recorded in `docs/architecture.md` §10).

**Follow-ups**

- **WP-36:** build the site with the real `YGG_SITE_URL`, `YGG_APP_URL` and (if any) `YGG_STATUS_URL`; serve it from Caddy (separate host from the app); serve `security.txt` on the app host too if wanted; finish the install guide (production Compose, DNS/TLS, SMTP, storage choice, upgrades) and drop its "Not released yet" caution.
- **Maintainers:** confirm partners, sponsors, funders and donation channels (`src/data/people.ts`), the CITATION.cff authors, a DOI once one exists, and publications.
- Terms of use and the hosted privacy notice, then link them from the footer and the request form (WP-33b follow-up).
- Reconcile `docs/brand/` with the brand board (WP-06 follow-up); the lockup and favicon follow `logo.svg` automatically.

**Gotchas**

- Run outside a terminal (agents, CI), `astro dev` and `astro preview` start **detached** background servers; stop them with `pnpm --filter @yggdrasil/landing exec astro dev stop` or by PID.
- Markdown docs cannot read `src/config.ts`; pages that link to the source host are `.mdx` and use `sourceFile()`/`sourceUrl`.
- The build prints Rolldown `MODULE_LEVEL_DIRECTIVE` warnings for MDX (`use astro:head-inject`) and a Starlight note that the `i18n` collection is absent; both are harmless.
