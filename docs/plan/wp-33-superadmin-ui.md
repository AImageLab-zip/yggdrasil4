# WP-33 · Superadmin console UI and request form

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-07, WP-32
- **Spec:** §11 (step 1), §13 (superadmin console), §16 (request form); `docs/architecture.md` §6

## Goal

The superadmin console, and the public "Request a project" form as an SPA route.

## Scope

- **Console routes:**
  - projects table (sortable, filterable);
  - project detail with charts (follow the dataviz skill);
  - requests inbox;
  - users;
  - instance health;
  - actions with confirmation dialogs (quota, read-only, archive, delete);
  - audit log viewer and export.
- **Public form:** `/request` with the §16 fields:
  - name, institution, email verified by OTP, project summary;
  - modalities, estimated data volume, number of annotators;
  - ethics approval status, expected duration, hosted or on-prem support.
  - A confirmation screen follows submission.

## Out of scope

The landing page itself (WP-35).

## Acceptance

- E2E: submit a request → the superadmin approves it → the requester receives the invite and opens the wizard.
- axe reports zero violations on the console pages and the form.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
