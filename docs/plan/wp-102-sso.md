# WP-102 · Institutional single sign-on

- **Status:** todo
- **Phase:** 2, unified (Phase 3 list: institutional SSO, [later-phases.md](later-phases.md))
- **Depends on:** WP-101
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md), Phase 3 list: institutional SSO, first)

## Goal

Members sign in through their institution's identity provider instead of an email code.

## Scope

- OIDC (and SAML through a bridge if simpler) configured per installation; replaces only the email-code step: keys still unlock in the browser (passkey, device key, recovery code).
- Account linking by verified email; the console shows the provider; the email code stays as a fallback the installation can switch off.
- Test against a local OIDC provider in compose (e.g. Keycloak or Dex) in E2E.

## Out of scope

SCIM provisioning.

## Acceptance

- E2E: sign in through the local OIDC provider, unlock keys, open a project.
- Guides for new or changed pages; FormatJS messages (en and it); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
