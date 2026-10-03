# WP-10 · Members, invitations, key epochs

- **Status:** done-with-followups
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

**What exists** (`apps/api/src/ygg_api/projects/`, migration `0004`)

- **`models.py`:** `memberships` gained `invitation_id` (unique per project) and `record_seq` (FK → `signed_log`: the record that last created or changed the membership; the creator's is set by the genesis). New `key_epochs` (PK `(project_id, epoch)`; `public_key`, `log_seq` → the `epoch` record, `chain` = `sk_{e-1}` sealed to this epoch's key, null for epoch 1) and `key_wraps` (PK `(project_id, recipient_id, epoch)`; `recipient_id` is a user or full-project processor ID, so no FK to users).
- **`epochs.py`:** `Rotation` (`record`, `chain`, `wraps[]`), `recipients(state)` (log members + active full-project processors), **`rotate(db, project, rotation, signer)`** (epoch must be current + 1 → 409 `epoch-conflict`; `log.append` → 409 `log-conflict`; chain present iff epoch ≥ 2 → 422 `chain-entry`; wraps to exactly the recipients → 422 `wrap-recipients`; epoch 1 moves `shell → keyed`), **`activate_if_ready`** (`keyed → active` once `MIN_ADMINS = 2` admins of the log hold a wrap of the current epoch). Routes `POST /v1/projects/{id}/epochs` and `GET /v1/projects/{id}/wrap` (the caller's newest wrap plus chain entries newest first, the processor context's `EpochWrap` shape; 404 `no-wrap`).
- **`members.py`:** `GET …/members?state=&after=` (`usage.read`, i.e. admins; each row carries the account's current `keys` for signing `member-key` and wrapping), `POST …/invitations` (`invitation` record + `flags` + `siteId`; creates the account, `invited` or `awaiting_key`, emails; 422 `unknown-role`, `unknown-site`, `record-rejected` for a non-normalized email; 409 `already-member`, `member-quota`), `POST …/members/{userId}/key` (`member-key` record + `wrap {epoch, key}`; 409 `project-not-keyed`, `no-identity`, `stale-epoch`, `keys-changed`), `POST …/members/{userId}/role` (`role-change` record), `PATCH …/members/{userId}` (unsigned `flags`, `siteId`), `POST …/removals` (`removal` record + optional `rotation`; 422 `rotation-required` when the subject is a member), `GET /v1/me/invitations` (the caller's `invited`/`awaiting_key` memberships).
- **`notify.py`:** job `projects.send_invitation_email(to, project_title, role)`, also sent to the first admin of a new shell (WP-09 follow-up).
- **Elsewhere:** `PUT /v1/me/keys` moves the account's `invited` memberships to `awaiting_key` when it first sets an identity; audit actions `project.epoch`, `member.invite|key|role|update|remove`, `invitation.revoke`; `MemberFlags` fields default to false; `yggdrasil_processor.crypto` exports `SEALED_KEY_BYTES`. Spec §4 lists the new plaintext columns (membership invitation and record, key epochs and wrap recipients).
- **Tests:** `tests/test_members.py` (12): the full invite → keys → `awaiting_key` → wrap → `active` path, the two-admins rule (by invitation and by promotion), epoch checks, two concurrent rotations by two admins (one 201, one 409), wraps and chains opened with the SDK and refused to anyone but their recipient, removal with and without rotation, invitation revocation, log order and signature checks, invitation validation and quota, a key change after an identity reset, and the invitation email through the worker and Mailpit. The `Keyring` helper in that file is an admin's client (log view, epoch keys, recipients).

**Verification:** `make check` green (pytest 567, Vitest 243 + 175 + 24 + 20). `make gen` regenerated `apps/api/openapi.json` and `apps/web/src/api/schema.d.ts`.

**Decisions**

- **Endpoints combine a record with what it needs:** admission = `member-key` + wrap; removal = `removal` + rotation (signed on top of the removal). A removal whose subject is a pending invitation's ID revokes it without a rotation. Removed members' wraps are deleted.
- **One "awaiting a wrap" state.** Invitees with keys and members whose identity was reset both wait as `awaiting_key`; admitting them is the same request, with or without an invitation ID in the `member-key` record.
- **Members and invitations need `members.manage`** and so work in `shell`, `keyed`, `active` and `read-only`. Invitations can be sent while a project is a shell; admission waits for epoch 1. Keying wraps only to the log's members (normally just the creator), so a new project stays `keyed` until a second admin is admitted or promoted.
- **Pending members see nothing of the project** (`require` admits only `active`), only `GET /v1/me/invitations` (WP-09's open question).
- **Activation is one-way:** a project whose admins drop below two later stays `active` (spec §8's two-admin rule is the wizard's, WP-15).
- The server checks wraps structurally (80 bytes, recipient set); it cannot check what they open to. Clients open with `open_epoch_chain`, which checks every key against the log.

**Follow-ups**

- **WP-11 / WP-25 / WP-29:** reject writes whose epoch ≠ `projects.epoch` (409 `stale-epoch`, as `routes._store` does); uploads are already refused until `active` by `STATUS_ALLOWS`.
- **WP-14:** drive these endpoints from the crypto worker: auto-admit only for never-seen keys (specs/ygg1 §14.3), safety codes otherwise; rotate on removal with wraps to `recipients(state)` of the client's own replay; open `GET …/wrap` with `openEpochChain`.
- **WP-29:** processor registration (`processor` record) and full-project wraps: `recipients()` already includes active full-project processors, so a rotation must wrap to them; a processor removal through `POST …/removals` currently answers 422 (no membership) and needs a processor branch, plus the processor's `GET …/context` wrap from `key_wraps`.
- **WP-32:** an identity reset must also set the user's `active` memberships to `awaiting_key` (and the admin then signs a `member-key` without invitation). `GET /v1/users/{id}/public-keys` is still open to any signed-in user; the member list now carries the keys admins need, so it could be restricted to co-members.

**Gotchas**

- A refused request rolls back its log append; a test client that signed with `advance=True` must resync its head (`Keyring.resync`).
- Running the worker in a test sends every queued email; delete other jobs first (see the email test).

