# WP-103 · Plugin API publication and plugin catalog

- **Status:** done-with-followups
- **Phase:** 2, unified (Phase 3 list: plugin catalog, [later-phases.md](later-phases.md))
- **Depends on:** WP-101
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md), Phase 3 list: plugin catalog, first)

## Goal

Third parties can add modality and task plugins, and an installation can list and enable them.

## Scope

- Publish the plugin API (`packages/plugin-api`) as a documented, versioned package with a template plugin.
- An installation-level list of enabled plugins (superadmin console), loaded under the CSP (no eval), with integrity hashes.
- Docs on the landing site: writing a modality plugin and a task plugin.

## Out of scope

A public marketplace service.

## Acceptance

- A template plugin built from the docs is enabled in the console and used in a project in E2E.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Contract** `specs/plugin/package-v1.schema.json` (`urn:ygg:schema:plugin:package:1`, specs 1.25.0): the package manifest `yggdrasil-plugin.json` (ID outside `ygg`, version, name, author, licence, homepage, `apiVersion`, `module`, `integrity` `sha384-…`, `provides` by ref). Rules beyond the schema (server and console): every provided ref lies under the package ID; the module provides exactly those refs (checked when the app loads it).
- **Plugin API 1.0.0** (`packages/plugin-api`, `README.md`, `CHANGELOG.md`): `src/host.ts` (`PLUGIN_API_VERSION`, `PluginHost`, `PluginFactory`, `PluginContribution`, `apiCompatible`, `contributionProblems`, `schemaCheck`); subpaths `./author` (`definePlugin`, `host()`), `./jsx-runtime` (JSX through the host's React), `./ingest` (ingest workers); `AnnotationTypePlugin` gained `modalities` and `defaultConfig`.
- **API** `apps/api/src/ygg_api/plugins/` (`models.PluginEntry`, table `plugin_catalog`, migration `0038`; `catalog.py`): `Superadmin` `GET|POST /v1/admin/plugins`, `POST …/{id}/enable|disable`, `DELETE …/{id}`; public `GET /v1/plugins`, `GET /v1/plugins/{id}/module.js`. Audit `plugin.add|enable|disable|remove` (instance chain). Gates in `test_authz_sweep.py`; tests `test_plugins.py`.
- **Web**: `src/catalogPlugins.ts` (loader: modulepreload with integrity, `import()`, contract check, scratch registry; `catalogLoad()`), `src/pluginHost.ts` (the host, its own chunk), `main.tsx` awaits the loader before rendering; console section `/admin/plugins` (`admin/PluginsPage.tsx`, `admin/pluginPackage.ts`, data functions in `admin/data.ts`, nav item, tour `console.plugins`, error messages for the `plugin-*` problems); the wizard reads its type list at render and offers third-party types on the modalities they name (`TasksStep.entriesFor`), with their `defaultConfig` (`items.initialConfig`).
- **Template plugin** `examples/plugin-template` (workspace package `@yggdrasil/plugin-template`; `examples/*` joined `pnpm-workspace.yaml`): `org.example.rating@1`, a star rating (patient to asset level; series level on image2d, volume, video and slide entries), built by Vite library mode into one ~4 KB module with no imports, `scripts/package.ts` writing `dist/yggdrasil-plugin.json` with the integrity; Vitest renders its control and editor with a host built from the real libraries.
- **Docs**: landing pages `docs/plugins.mdx` (the catalog, the package, trust, versions, limits), `docs/task-plugin.mdx`, `docs/modality-plugin.mdx` (sidebar group "Plugins"; specs page row); architecture §36; spec §1 principle 3, §4 (Plugin catalog entry row), §13 (Plugins); `specs/README.md` row and 1.25.0 changelog; CLAUDE.md (layout row, build command).

**Commands**

- `pnpm --filter @yggdrasil/plugin-template build` (the package in `examples/plugin-template/dist/`), `… test`.

**Decisions** (no questions asked; the recommended option each time)

- **Host injection** instead of import-map bare specifiers: a catalog plugin's default export is a factory that gets the app's React, JSX runtime, React Intl, design system and plugin API runtime. An import map cannot be extended after load under the hash-pinned CSP, and Vite's development dependency URLs carry version queries a map would have to follow. Authors still write ordinary JSX (`@jsxImportSource @yggdrasil/plugin-api`) and components (`host()`).
- **One ES module per plugin, stored in the database** (≤ 4 MiB), served from the app's origin with immutable caching: no CSP change, covered by the database backup; a modality plugin's ingest worker is the same module (`new Worker(import.meta.url)`).
- **Integrity through `<link rel="modulepreload" integrity>`** then `import()` of the same URL, so the browser enforces the hash, not a fetch-then-import check that could race.
- Entries are **added disabled**; enabling one version **disables the package's other versions**; two packages whose refs meet cannot both be enabled (409 `plugin-conflict`); only disabled entries can be removed.
- **The plugin list and modules are public** (loaded before sign-in; programs, not patients).
- **Publication** means a versioned, documented package in the repository (`PLUGIN_API_VERSION` 1.0.0, README, changelog, template, guides). Nothing was published to npm: that, with declaration files of the contract and of `@yggdrasil/specs`' types, is the owner's step at the first release (the package stays `private` in the workspace until then).
- The E2E's task is **patient-level** (the server's and clients' rule 3 leave non-`ygg` refs to their authors at any level; series-level placement is covered by the wizard's `entriesFor` and the template's `modalities`).

**Verification** (this session)

- `make check`: lint and typecheck green; tests green (pytest 1951 passed, 8 skipped; Vitest web 615 passed, 1 skipped; plugin-api 45; template 5). The first `make check` run hit a 5 s Vitest timeout in `ShapeTaskField.test.tsx` under load (passes alone and on the rerun; unrelated).
- `uv run pytest apps/api/tests/test_plugins.py apps/api/tests/test_authz_sweep.py`: 14 passed.
- `playwright test e2e/plugins.spec.ts e2e/a11y-routes.spec.ts`: 9 passed (the template built, added and enabled in the console with axe on the dialog and the page, loaded after a reload, a patient-level task answered with its control, autosaved and submitted with body `{stars: 4}`; a module served with other bytes reported `failed-integrity`; `/admin/plugins` in the route sweep).
- `pnpm --filter @yggdrasil/landing test` (links: none broken) and `… a11y` (16 pages × 4 variants, no violations); `pnpm --filter @yggdrasil/web build` builds (the loader and host are their own chunks).
- `CI=1 make e2e`: 189 passed, 3 skipped (opt-in), 1 flaky (`formats.spec.ts`, the known host-load flake, passed on retry), 12.5 min.

**Follow-ups**

- No third-party **modality** plugin runs end to end: the loader registers modalities, the guide describes ingest workers and viewers, but there is no example modality plugin or E2E for one.
- The production smoke suite (`e2e-prod`) does not load a catalog plugin; the E2E run checks the CSP through the dev server's production headers, not the production import map's integrity together with a modulepreload.
- npm publication of `@yggdrasil/plugin-api` (with declaration files) and of a types package for `@yggdrasil/ui`: owner, with the release work.
- Plugins' strings are their own English; the Italian UI (WP-80) does not cover them.
