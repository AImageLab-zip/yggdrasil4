# WP-103 · Plugin API publication and plugin catalog

- **Status:** todo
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

(to fill in)
