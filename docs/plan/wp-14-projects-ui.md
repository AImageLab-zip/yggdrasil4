# WP-14 · Projects UI and key re-share

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-08, WP-10
- **Spec:** §2, §8 (recovery option D, "Recovery: re-share only" badge), §9 (invitations, safety code); `docs/architecture.md` §4.5, §15 (deviation 2)

## Goal

The project list, overview and members screens, plus the client-side logic that safely gives members the project key.

## Scope

- **Project list and overview:** status, the user's role, badges (including "Recovery: re-share only"), and an entry point to the wizard for `shell` and `keyed` projects.
- **Members page:**
  - invite with role, flags and site; the invitation is signed in the crypto worker;
  - change roles (signed);
  - remove a member: a signed removal plus an epoch rotation (new keypair, chain entry, wraps for the remaining members), built in the worker and submitted together.
- **Re-share automation:**
  - when an admin opens the app, their client verifies the signed log;
  - it then wraps the latest epoch key for awaiting members whose invitation is admin-signed and whose key is new to this client.
- **Key changes:**
  - a known member presenting a new key (for example after a reset) triggers a confirmation dialog;
  - the dialog shows a safety code covering both people's keys;
  - nothing is wrapped until the admin confirms.
- **TOFU store:** pinned key fingerprints and the pinned admin root, kept in encrypted IndexedDB.
- **Project audit tab:** shows events, with reasons decrypted client-side.

## Out of scope

The wizard (WP-15, WP-16).

## Acceptance

- Playwright with several browser contexts:
  - admin invites → invitee signs in and creates keys → the admin's client auto-wraps → the invitee decrypts a project secret;
  - a simulated key change requires confirmation;
  - a removal rotates the epoch, and the removed member gets no new wraps.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
