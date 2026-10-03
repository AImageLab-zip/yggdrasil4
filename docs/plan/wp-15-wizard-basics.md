# WP-15 · Wizard I: basics, members, publish

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-13, WP-14
- **Spec:** §8 (unrecoverable data if all admins lose access), §11 (steps 2, 7, 9; templates); `docs/architecture.md` §4.5

## Goal

A project admin turns a project shell into an active project with a signed first manifest.

## Scope

- **Wizard frame:**
  - step navigation;
  - a manifest draft with per-step validation (Ajv against `specs`);
  - the draft persisted locally, encrypted, and resumable.
- **Basics:**
  - name, summary, sites, retention period, ethics approval reference;
  - the anonymization declaration;
  - the acknowledgement that data is unrecoverable if every admin loses access;
  - generation of the project keypair (epoch 1) in the worker, moving the project from shell to keyed.
- **Members:** reuse the WP-14 invite flow. The step requires at least two admins and says plainly why.
- **Review and publish:**
  - a summary plus the manifest JSON;
  - the manifest is signed in the worker and published;
  - the project becomes active once at least two admins hold wraps.
- **Templates:** import a manifest JSON (validated) and export the current one as a reusable template. The starter templates from `specs/templates` are offered.

## Out of scope

The data-structure, modalities and tasks steps, and edits after publishing (WP-16).

## Acceptance

- E2E: shell → basics → second admin accepted → publish v1 → project active.
- An imported template validates and round-trips.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
