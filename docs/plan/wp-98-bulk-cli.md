# WP-98 · Bulk upload command line (`ygg`)

- **Status:** todo
- **Phase:** 2 (item 3, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 3 and the owner's decisions there first)

## Goal

A `ygg` command uploads large datasets with the same de-identification and encryption as the browser.

## Scope

- TypeScript compiled with Deno, reusing `@yggdrasil/deid` and `packages/crypto`; sign-in with a device key; resume; mapping files.

## Out of scope

Export from the CLI (the export worker replaces it).

## Acceptance

- Integration test: upload a folder with the CLI and open it in the web app.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
