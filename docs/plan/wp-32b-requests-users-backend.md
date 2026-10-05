# WP-32b · Superadmin backend II: project requests and users

- **Status:** done-with-followups
- **Phase:** 1 — MVP *(may run alongside frontend WPs)*
- **Depends on:** WP-05, WP-10
- **Spec:** §8 (how superadmins help), §11 (step 1), §13 (requests inbox, users), §16 (request form fields); `docs/architecture.md` §6, §15 (deviation 6)

## Goal

The project request flow from the public form to a project shell, and user administration including identity reset. (Split from WP-32 at G1.)

## Inputs from earlier WPs

- Email verification: `POST /v1/auth/otp` with purpose `verify-email`, then `redeem_email_verification(db, token) -> email | None` (single use, 1 hour) (WP-05).
- Shell creation: `projects.routes.create_shell()` (also used by `ygg-admin create-project`); the first admin gets the invitation email (WP-09, WP-10).
- Identity reset (WP-05, WP-10 follow-ups): null `x25519_public`, `ed25519_public` and `key_bundle`, delete `key_slots`, and set the user's `active` memberships to `awaiting_key`; the next `PUT /v1/me/keys` increments `key_generation`; admins then re-admit with a safety code (WP-14b).
- Suspension sets `users.status`; existing sessions stop at once (WP-05).

## Scope

- **Project requests:**
  - a public endpoint (verified email token) with the §16 fields: name, institution, project summary, modalities, estimated data volume, number of annotators, ethics approval status, expected duration, hosted or on-prem support;
  - rate limits per IP and per email;
  - an inbox with approve, decline and ask-for-details (emails to the requester);
  - approving creates a project shell with the requester as its admin (creating the account if needed) and audits on the instance chain.
- **Users:** search by email, suspend and reinstate, sign-in history (sessions kept 30 days), reset identity.
- **Optional:** restrict `GET /v1/users/{id}/public-keys` to co-members and invitees (WP-05, WP-10 follow-ups).

## Out of scope

The UI (WP-33b).

## Acceptance

- Endpoint tests: a request needs a fresh verification token; approve creates the shell and sends the invitation (through the worker and Mailpit); decline and ask-for-details email the requester; superadmin-only routes refuse others.
- After an identity reset, the user's memberships are `awaiting_key`, old sessions keep working but keys are gone, and `PUT /v1/me/keys` sets a new identity.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

**What exists** (`apps/api/src/ygg_api/instance/`, migration `0011`)

- **`models.py`:** `project_requests` (`ProjectRequest`): verified `email`, `requester_name`, `institution`, `project_title`, `summary`, `modalities` (text array, free text or catalog names, may be empty for forms-only projects), `data_volume`, `annotators`, `ethics` (`approved | pending | not-required`), `duration`, `support` (`hosted | on-prem`), `status` (`pending | details-requested | approved | declined`), `handled_by` (FK users, SET NULL), `handled_at`, `reply` (the latest message emailed), `project_id` (FK projects, SET NULL). Spec §4 has a "Project request" row for these plaintext columns.
- **`requests.py`:**
  - Public `POST /v1/project-requests` (no session; the web `Origin` is still required): body `verificationToken` + the form fields; 201 `{id, email, createdAt}`. It counts `project-request-ip` first, redeems the token (`redeem_email_verification`; 400 `verification-invalid` for missing, expired or spent tokens, and the failed attempt still counts against the IP), then counts `project-request-email`. A refused body (422) or a 429 rolls back, so the token is not spent. New settings: `project_requests_per_ip` (10) and `project_requests_per_email` (3) per `rate_limit_window_seconds`.
  - Inbox `GET /v1/admin/project-requests?status=&after=&limit=` (ascending ID) and `GET …/{id}`; `POST …/{id}/approve` `{slug, title?, summary?, quotas?}` calls `create_shell` with the requester's email as first admin (the account is created if missing, and the invitation email is queued). It answers 409 `slug-taken`, 422 `admin-is-superadmin` or 409 `requester-suspended`, and the request stays open. `POST …/{id}/ask` `{message}` sets `details-requested`; `POST …/{id}/decline` `{message?}` sets `declined`. Both queue `instance.send_request_email` (text plus escaped HTML; the requester answers by replying). Once a request is `approved` or `declined`, every action answers 409 `request-closed`. Audit (instance chain): `project-request.approve|ask|decline`; approval also writes `project.create` in both chains through `create_shell`.
- **`users.py`:** `GET /v1/admin/users?email=&status=&after=&limit=` (`AdminUser`: status, flags, sign-in time, `hasKeys`, `keyGeneration`, `keysUpdatedAt`, `passkeyCount`, `projectCount`; the email search is a case-insensitive substring match, and `%` and `_` match literally), `GET …/{id}` (`AdminUserDetail`: also `memberships` with project slug, title and status, `passkeys` with name, PRF, backed-up and times, and `sessions`, the sign-in history newest first with up to 200 rows and an `active` flag), `POST …/{id}/status` `{status: active|suspended}` (suspension also revokes every session; setting the current status changes nothing; 409 `own-account` for oneself; audited `user.suspend` / `user.reinstate`), and `POST …/{id}/reset-identity` (`reset_identity`).
- **Elsewhere:** `auth.keys.reset_identity` now also audits `user.identity-reset` in the chain of every project whose membership it moved to `awaiting_key` (chains are locked in project-ID order, then the instance chain). `sessions.revoke_user_sessions`. `GET /v1/users/{id}/public-keys` now answers only the account itself and people who share a project with it where one of the two is an active member (invited, awaiting or active, never removed); anyone else gets 404. The web app never called it. `jobs.TASK_MODULES` gained `ygg_api.instance.requests`. Architecture §7 (*Superadmin console*) records the decisions.
- **Tests:** `apps/api/tests/test_requests_users.py` (10): a forged, replayed or expired token is refused, invalid bodies do not spend the token, and a foreign origin is refused; per-IP and per-email limits (a 429 keeps the token); every inbox and user route refuses anonymous callers, members and OTP-only superadmins; approval (listing and filters, slug clash leaves it pending, shell with quotas and the requester as active admin and creator, audit, `request-closed`, the invitation through the worker and Mailpit); approval for an existing account with a new title, and refusal for a superadmin requester; ask and decline (stored reply, filters, audit, three emails through the worker and Mailpit, HTML escaping); email search (escaping, paging); suspension (sessions revoked, sign-in refused, idempotent, reinstating needs a new sign-in, history, audit, own account); identity reset (memberships `awaiting_key`, the old session works, `keys-not-set`, slots gone, `PUT /v1/me/keys` sets generation 2, audited in both chains); public-key scoping. `test_auth_keys` and `test_members` were updated for the scoping and the extra chain event.

**Verification:** `make check` green (pytest 789 passed, 1 skipped; Vitest specs 300, crypto 181, plugin-api 29, ui 39, web 151 and the other suites). `make gen` regenerated `apps/api/openapi.json` and `apps/web/src/api/schema.d.ts`, and a second run shows no drift. Migration `0011` downgrades to `0010` and upgrades again on the dev database; `alembic check` is clean with one head. `CI=1 playwright test e2e/members.spec.ts` (it uses `ygg-admin reset-identity`): 4 passed.

**Decisions**

- **The form asks for a project title** beside the requester's name (spec §16 lists "name", which reads as the person's). Approval takes the slug and may override the title. The public summary starts empty, because the request summary is for superadmins; the new admin writes the public one in the wizard.
- **Conversation is by email:** ask-for-details keeps the request open (`details-requested`), and the requester replies to the email. Only the latest message is stored (`reply`).
- **Approving a suspended requester is refused** (409 `requester-suspended`): reinstate them first.
- **Suspension revokes sessions** (stricter than WP-05's status check alone), so a reinstated account signs in again.
- **Identity reset keeps sessions and passkeys** (the acceptance asks that old sessions keep working); it does not revoke a lost device's passkey.
- Submissions are not audited (no actor); the row's `created_at` records them. Superadmins are not emailed about new requests.

**Follow-ups**

- **WP-33b:** the routes above; `POST /v1/auth/otp` `{purpose: "verify-email"}` → `…/verify` → `verificationToken` (valid 1 hour, single use) → `POST /v1/project-requests`. Map 400 `verification-invalid` to "verify again" and 429 to `Retry-After`. The inbox lists oldest first; `handledBy` is a user ID (resolve it with `GET /v1/admin/users/{id}`). The reset dialog should explain the re-share step. For an E2E that submits many requests from 127.0.0.1, add `YGG_PROJECT_REQUESTS_PER_IP` to `apps/web/e2e/env.ts`.
- **Later:** retention for declined or approved requests (they hold the requester's name and institution); optional email notice to superadmins of new requests; a superadmin action to revoke a user's sessions or passkeys without suspending (a lost device's passkey still signs in after a reset); terms-of-use link on the form (spec §18 open item).

**Gotchas**

- `ApiModel.model_dump()` serializes by alias (camelCase); pass `by_alias=False` to build ORM rows from a body.
- Mailpit's `Text` has CRLF line endings.
