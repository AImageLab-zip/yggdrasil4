# WP-10 · Members, invitations, key epochs

- **Status:** todo
- **Phase:** 0 — Foundations
- **Depends on:** WP-09
- **Spec:** §2, §8 (key hierarchy item 2, recovery option D), §9 (invitations, awaiting key, safety code); `docs/architecture.md` §4.2, §4.5, §15 (deviation 2)

## Goal

The membership lifecycle with admin-signed records, project key epochs rotated by compare-and-swap, and per-member key wraps.

## Scope

- **Memberships:**
  - role and flags (`can_upload`, `reviewer`, `can_run_processors`, `can_export`);
  - optional site scope;
  - state `invited | awaiting_key | active | removed`;
  - a reference to the signed record that created or changed the membership.
- **Invitations:**
  - an admin posts a signed invitation (email, role, flags, site);
  - the server creates the user if needed and emails the invitee;
  - the membership moves to `awaiting_key` once the invitee has identity keys.
- **Signed log:**
  - store the exact signed bytes, type, signer and a per-project sequence;
  - a members-only endpoint returns the log so clients can verify it.
- **Epochs:**
  - `POST /v1/projects/{id}/epochs` carries the signed epoch record, the chain entry and wraps for every current member and full-access processor. It is a compare-and-swap on the expected current epoch and returns 409 on conflict.
  - Epoch 1 is created when the project is keyed (`shell → keyed`).
- **Wraps:**
  - admins' clients can list members awaiting a wrap and post wraps;
  - each member can fetch their own latest wrap plus the chain entries.
- **Removal:** a signed removal is submitted together with the rotation it requires, in one request.
- **Activation:** a project becomes `active` only when at least two admins hold wraps. Uploads stay blocked until then (WP-11 enforces this through the status).
- **Processors:** full-access processors appear as wrap recipients. WP-29 wires them in.

## Out of scope

- The client logic that decides when to wrap (WP-14).
- Any UI.

## Design notes

- The server checks signatures structurally (known admin key, valid signature, sequence). Clients stay the trust anchor.
- Writes of encrypted objects carry an epoch. WP-11, WP-25 and WP-29 reject non-current epochs.

## Acceptance

- **Tests:**
  - invite → keys → `awaiting_key` → wrap → `active`;
  - two concurrent rotations: exactly one wins and the other gets 409;
  - removal without a rotation is rejected;
  - the ≥2-admins rule;
  - log ordering and signature checks;
  - a wrap is visible only to its recipient.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

_To be written by the session that executes this WP._
