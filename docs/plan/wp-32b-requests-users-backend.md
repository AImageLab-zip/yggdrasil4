# WP-32b · Superadmin backend II: project requests and users

- **Status:** todo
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

_To be written by the session that executes this WP._
