# WP-14b · Members UI and key re-share

- **Status:** todo
- **Phase:** 1 — MVP
- **Depends on:** WP-14
- **Spec:** §2, §8 (recovery option D), §9 (invitations, safety code); `docs/architecture.md` §4.5, §15 (deviation 2)

## Goal

Project admins manage members from the web app, and their client gives members the project key safely: automatically only where the trust policy allows it, with a safety-code confirmation otherwise. (Split from WP-14 at G1.)

## Inputs from earlier WPs

- API (WP-10): `GET …/members?state=` (rows carry each account's current keys), `POST …/invitations` (`invitation` record + flags + site), `POST …/members/{userId}/key` (`member-key` record + wrap), `POST …/members/{userId}/role` (`role-change` record), `PATCH …/members/{userId}` (unsigned flags and site), `POST …/removals` (`removal` record + `rotation` with chain entry and wraps; a pending invitation's ID revokes it without a rotation), `POST …/epochs`. Errors to handle: `log-conflict` (resync the head and retry), `epoch-conflict`, `keys-changed`, `stale-epoch`, `rotation-required`.
- Policy (specs/ygg1 §14.3, WP-03): wrap automatically only for an admin-signed invitation whose invitee key this client has never seen; any key change for a known member needs explicit confirmation with `safetyCode`. Rotations wrap to the members and active full-project processors of the client's own replay.
- WP-14 provides the replayed `LogState`, the trust store (seen keys), and the epoch keys in the worker.
- `apps/api/tests/test_members.py`'s `Keyring` is a Python model of an admin client; mirror its flows.

## Scope

- **Members page:** list with roles, flags, sites and states; invite with role, flags and site (the invitation record is signed in the worker); change roles (signed); edit flags and site; revoke an invitation.
- **Removal:** a signed removal plus an epoch rotation (new keypair, chain entry, wraps for the remaining recipients), built in the worker and submitted together.
- **Re-share automation:** when an admin opens the app, their client checks each project's `awaiting_key` members and admits (`member-key` + wrap) those whose admin-signed invitation names a key new to this client.
- **Key changes:** a known member presenting a new key (after an identity reset) appears as "needs confirmation"; the dialog shows the safety code covering both people's keys; nothing is wrapped until the admin confirms.
- **Two-admin rule:** show why a `keyed` project is not `active` yet (fewer than two admins with a wrap).

## Out of scope

The wizard's members step (WP-15 reuses this flow).

## Acceptance

- Playwright with several browser contexts:
  - admin invites → invitee signs in and creates keys → the admin's client admits them on its next load → the invitee decrypts the project secret;
  - after an identity reset (simulate with the API test helpers or `ygg-admin`), the admin must confirm a safety code before the member gets a wrap;
  - a removal rotates the epoch; the removed member gets no new wrap and the others still decrypt.
- axe on the members page and the dialogs, both themes.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
