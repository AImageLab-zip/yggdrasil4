# WP-95 · Annotation migration on manifest edits

- **Status:** todo
- **Phase:** 2 (item 19, [later-phases.md](later-phases.md))
- **Depends on:** WP-81
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 19 and the owner's decisions there first)

## Goal

A manifest edit can remove or rename a label, option or task in use, by migrating or archiving the annotations that use it.

## Scope

- At publish, the admin chooses per affected item: map to another label or option, or archive; migration runs in the admin's browser (re-encrypting as needed) and is recorded in the audit.
- Archived annotations stay readable and exportable.

## Acceptance

- E2E: remove the Sex option "Male" from seed-demo by mapping it, publish, see the answers migrated.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
