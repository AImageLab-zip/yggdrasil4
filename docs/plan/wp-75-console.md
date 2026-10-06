# WP-75 · Console: request notices, session revocation, scale

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: console)
- **Depends on:** WP-43 (session revocation on reset); after WP-54g (the last export WP)
- **Spec:** §13 (superadmin console); `docs/architecture.md` §6, §7

## Goal

Superadmins learn about new project requests, can cut off a lost device without suspending its owner, and the console stays fast with many projects and long audit chains.

## Inputs from earlier WPs

- WP-32b, 33b: superadmins get no email about new project requests, and the inbox has no unread count.
- WP-32b, 33b: a superadmin cannot revoke a user's sessions or passkeys without suspending them; a lost device's passkey still signs in after an identity reset (WP-43 revokes sessions on reset but leaves passkeys).
- WP-33: the projects table loads every project at once; task completion shows manifest IDs (names may be encrypted); sites show as short IDs.
- WP-32: usage figures are correlated subqueries per project.
- WP-14: the project page's audit tab loads the whole chain.
- Superadmin routes answer plaintext metadata only (`CLAUDE.md` invariant).

## Scope

- **Request notices:** an email to superadmins (opt-out per account) when a verified request arrives, and an unread count in the console's navigation.
- **Revocation:** on a user's console page, "Sign out all sessions" and "Remove passkey" (each audited in the instance chain); an identity reset also offers to remove the user's passkeys.
- **Scale:** server-side paging and sorting of the projects table; usage figures from one aggregate query (or a cached materialization refreshed by the daily job); the project audit tab as an infinite query.
- **Names:** task completion shows plaintext task names when the manifest is plaintext and IDs otherwise, labelled as such; sites by name (sites are plaintext per spec §4).

## Out of scope

Institutional SSO (Phase 3).

## Acceptance

- API tests for the notice job, the revocation routes (and their sweep gates in `test_authz_sweep.py`), the paging and the usage query.
- E2E (`console.spec.ts`): a new request raises the unread count and sends one email (Mailpit); revoking a user's sessions signs them out in another browser context; removing a passkey stops it signing in.
- `YGG_PERF=1`: the projects page with 1,000 projects loads its first page under a stated bound (report it).
- `make check` and `make e2e` are green; the a11y sweep covers any new route.

## Handoff notes

*Written by the session that executes this WP.*
