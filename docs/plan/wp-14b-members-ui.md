# WP-14b · Members UI and key re-share

- **Status:** done-with-followups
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

**What exists**

- **Worker (`apps/web/src/crypto/service.ts`)**, admin operations behind `requireProject` (verified log, no alert):
  - `signLogRecord(projectId, body)` for `invitation` and `role-change`: signed on the verified head as the unlocked identity and replayed there first (`signOnHead`), so a record the log would refuse fails as `record-refused` and never leaves the worker. Returns `SignedByMe` (`record`, `signature`, `signer`).
  - `reviewKey(projectId, candidate)` → `KeyReview`: `auto` (a pending invitation of the log whose email matches the member row, for an account and keys this client has never seen), `confirm` with `reason` (`key-change`, `known-person`, `keys-of-another`) and `safetyCode`, `bound` (the log already binds these keys) or `unknown` (nothing to wrap).
  - `admitMember(projectId, candidate, {confirmed})`: re-reviews, refuses `confirmation-required` unless `auto` or `confirmed`, signs `member-key` (with the invitation ID for invitees, none for a member's key change) and wraps the current epoch key (`no-epoch-key` if this admin lacks it).
  - `removeMember(projectId, {userId, invitationId})`: a log member → `removal` + rotation (`rotateEpoch`, the `epoch` record signed on top of the removal, wraps to `recipientsOf` the replayed state: members and active full-project processors); a pending invitation → the revoking `removal`, `rotation: null`.
  - `safetyCode(other)`: specs/ygg1 §15 with the unlocked identity.
  - `LogStatus` now also carries `members` and `pendingInvitations` (IDs).
  - **`syncLog(projectId, after, entries)`** (signature changed): serialized per project, and `after` must still be the cursor, else `log-stale`. This fixes a WP-14 race: a log fetch that TanStack cancelled still reached the worker and, landing after a newer sync, read as a `rollback` and stored a permanent alert.
- **Page (`apps/web/src/projects/`)**:
  - `members.ts`: `membersQuery` (removed ones included), `keyReviewQuery`, `candidateOf`, `invite`, `changeRole`, `updateAccess` (unsigned PATCH), `remove`, `admit`, `refreshMembers`, `autoAdmitQuery` (`[...KEYED, projectId, "auto-admit"]`). Every signed change goes through `onLatestLog`: refetch `projectKeysQuery` (log + wrap) with `staleTime: 0`, submit, retry up to twice on `log-conflict`, `epoch-conflict`, `stale-epoch`.
  - `AutoAdmit.tsx`: mounted by `KeyGate` once unlocked; for every project the user manages with `epoch > 0` (shell, keyed, active, read-only) it runs `autoAdmitQuery` once per unlock and toasts what it shared.
  - `KeyNotice.tsx`: the log-alert / awaiting-wrap notice and `alertMessages`, moved out of `pages/Project.tsx` and shown on the members page too.
  - `data.ts`: `allPages` exported; `projectKeysQuery` passes its cursor to `syncLog`.
- **Pages:** `/projects/$projectId/members` → `pages/Members.tsx` (`MembersPage`): table of members (email, role, state, flags and site, an actions menu), the two-admin notice for `keyed` projects (admins with an active membership) and a no-key notice for shells; dialogs Invite (email, role, flags, site), Change role (log members only), Flags and site, Remove / Revoke invitation (alertdialog; which one depends on the verified log), Confirm a key (reason, safety code). Awaiting members show "Needs confirmation" with a Confirm key button, "Keys were reset; waiting for new ones", or "Not in the signed history". `pages/Project.tsx`: a Members link for admins (`members.manage`); the audit tab names actors by email for admins (`usage.read`). `pages/Projects.tsx`: an awaiting invitation lists the project's admins with this user's safety code for each.
- **API:**
  - `GET /v1/me/invitations` rows gained `admins: [{email, keys: PublicKeys}]` (active admins with keys) for the invitee's side of the safety code.
  - `ygg_api.auth.keys.reset_identity(db, user, actor_id=)`: WP-32b's identity reset (keys, bundle and slots cleared, `active` memberships → `awaiting_key`, instance audit `user.identity-reset`); `ygg-admin reset-identity <email>` calls it.
- **Tests:** Vitest `src/crypto/members.test.ts` (7: signing on the head and refusals, auto admission opened by the invitee, key change needing confirmation with a matching safety code, `known-person` and `keys-of-another`, unknown candidates, removal rotating to the remaining members only with the chain, `no-epoch-key`); `projects.test.ts` gained the stale-cursor race (fails without the fix). The worker test harness moved to `src/crypto/testing.ts` (`ProjectLog.push` appends worker-signed records). pytest: invitee sees admin keys; `test_identity_reset_waits_for_a_confirmed_key`. Playwright `e2e/members.spec.ts` (fresh projects per test, separate browser contexts): invite through the UI → invitee sets up keys and sees the admin's safety code → the admin's reload admits them, the project turns active → the invitee decrypts the secret; reset via `ygg-admin reset-identity` → the admin's reload admits nothing, the row needs confirmation, the dialog's code equals the member's → confirm → the member decrypts; removal → the removed account's `GET …/wrap` is 404, epoch 2, the remaining member decrypts the epoch-1 secret through the chain. axe in both themes on the members page and the invite, confirm-key, role, flags-and-site and remove dialogs.
- **E2E helpers:** `e2e/fresh.ts` (`FreshProject.create(label)`: admin account with a recovery code, shell, genesis, epoch 1, a `deid-uid` secret; `invite(email, role)`; `Account.create(email)` for people who never open a browser); `helpers.ts`: `yggAdmin(...)`, `unlockWithRecoveryCode(page, code, {trust})` (`signInSeeded` uses it).

**Verification:** `make check` green (pytest 593; Vitest web 48, crypto 176, ui 32, specs 248, …). `CI=1 pnpm exec playwright test --repeat-each 2 --retries 0`: 43/43. `make gen`: no drift.

**Decisions and deviations**

- **The wrap policy lives in the worker**, next to the keys: the page cannot wrap to an unreviewed key even by mistake. `known-person` follows specs/ygg1 §14.3 literally: keys of an account this client has seen before, even unchanged ones from another project, need a confirmation.
- **Auto admission also requires the member row's email to equal the signed invitation's.**
- **Which removal** (member with rotation, or invitation revocation) is decided from the verified log, not from the membership state: a reset member is `awaiting_key` but still a log member.
- **The invitee's side of the safety code** needed the admins' keys, so `GET /v1/me/invitations` returns them (a server could lie there; the comparison is what detects it).
- **`ygg-admin reset-identity`** implements WP-32b's reset now, for E2E; WP-32b adds the superadmin route and UI on top of `reset_identity`.
- React Aria's `TableBody` caches rendered rows per item: rows carry everything they render (`inLog`, `isMe`), so a newer verified log re-renders them.

**Follow-ups**

- **WP-15:** the members step can reuse `projects/members.ts` as is; the dialogs are local to `pages/Members.tsx` (extract `InviteDialog` and friends when the wizard needs them).
- **WP-29:** `removeMember` handles members and invitations; removing a processor needs a branch (the removal plus a rotation for full-project ones). `recipientsOf` already wraps to active full-project processors.
- **WP-32b:** route and audit for `reset_identity` (the instance event exists); consider recording it in each affected project's chain.
- **Key-change history:** specs/ygg1 §14.3 says clients SHOULD show every key change they replay with the signing admin; the worker keeps only the state, so this needs the replay to report `member-key` records without invitation.
- **Alert recovery** (WP-14 follow-up) is still open.

**Gotchas**

- `syncLog` now needs the cursor the entries were fetched from; pass what `logCursor` returned.
- A test that needs member changes should use `FreshProject`, never `seed-demo`: an admin's app auto-admits every waiting invitee of the projects it manages, and a removal rotates the epoch that `projects.spec.ts` asserts.
- Select buttons are named "<value> <label>" (`/Role$/`), and "Invite" needs `exact: true` beside "Actions for invite-…".
