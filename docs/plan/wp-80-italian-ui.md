# WP-80 · Italian UI

- **Status:** todo
- **Phase:** 2 (item 22, [later-phases.md](later-phases.md))
- **Depends on:** WP-107 (translations come last: every other WP is done)
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 22 and the owner's decisions there first)

## Goal

Every message, tour text, email and the landing site (including WP-109's redesign) exist in Italian, with a language switch. It runs last, after every feature WP, so the translation covers the final texts.

## Scope

- An `it` FormatJS catalog covering every message of the web app and its built-in plugins, and every tour text; `pnpm --filter @yggdrasil/web messages` and the catalog tests check that `it` has every ID of `en`.
- A language switch (account menu and sign-in page), remembered per account (server preference like the guide state, WP-77) with the browser language as the default.
- Emails in the recipient's language; the landing site and docs in Italian (Starlight i18n).
- Dates, numbers and units formatted per locale; RTL readiness checks (logical CSS properties) without an RTL language yet.

## Out of scope

Other languages.

## Acceptance

- Catalog tests fail on a missing or stale `it` ID.
- E2E: switching to Italian changes the UI and survives a reload and a second browser of the account; axe passes in Italian on every route of `a11y-routes.spec.ts`.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
