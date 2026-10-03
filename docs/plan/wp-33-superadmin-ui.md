# WP-33 · Superadmin console I: projects, health, audit

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-07, WP-32
- **Spec:** §13 (superadmin console); `docs/architecture.md` §6, §10

## Goal

The superadmin console for projects, instance health and the audit log. (G1 split the original WP-33; the request form, inbox and users are WP-33b.)

## Inputs from earlier WPs

- The console mounts under the same `app` guard; `me.isSuperadmin` is in `meQuery`; a superadmin's OTP session is redirected to `/passkeys` (WP-07).
- WP-32: usage, health, actions, crypto-shredding and audit export endpoints.
- `packages/ui` gains `Table` (sortable, filterable) and `Meter` here if earlier WPs did not add them. Charts follow the dataviz skill.

## Scope

- **Console routes:**
  - projects table (sortable, filterable);
  - project detail with charts;
  - instance health;
  - actions with confirmation dialogs (quota, read-only, archive, delete with typed confirmation);
  - audit log viewer and export.

## Out of scope

Requests, users and the public form (WP-33b); the landing page (WP-35).

## Acceptance

- E2E: a superadmin sets a project read-only and the project's members can no longer upload; deleting a test project removes it from the table.
- axe reports zero violations on the console pages, both themes.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
