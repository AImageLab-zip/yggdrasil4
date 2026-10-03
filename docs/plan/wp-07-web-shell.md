# WP-07 · Web shell and sign-in

- **Status:** todo
- **Phase:** 0 — Foundations
- **Depends on:** WP-05, WP-06
- **Spec:** §9, §12 (layout basics, accessibility, languages), §17 (AImageLab attribution, voice); `docs/architecture.md` §6, §10, §13

## Goal

The SPA skeleton: routing, data fetching, i18n, a typed API client, the app layout and email-OTP plus passkey sign-in. It also sets up the Playwright harness that every later UI WP uses.

## Scope

- **Libraries:**
  - TanStack Router (pick code-based or file-based routes and document why) and TanStack Query;
  - the React Aria `I18nProvider`;
  - FormatJS (`react-intl`) with an `en` catalog, plus an extraction check that fails CI on missing or unused message IDs;
  - the `@yggdrasil/ui` styles and fonts.
- **API client:**
  - openapi-fetch on `src/api/schema.d.ts`;
  - middleware that, on a 401, runs a single-flight refresh shared across tabs (Web Locks API) and retries the request once;
  - if the refresh fails, the user goes back to sign-in.
- **Layout:**
  - a top bar, the content area, and a footer with the "Yggdrasil by AImageLab" lockup;
  - an About dialog showing version, licence, credits and a link to the exact source commit (AGPL §13; inject the commit at build time).
- **Sign-in:**
  - email, then a 6-digit code (paste-friendly), then the session;
  - plain error messages for expired codes and too many attempts;
  - sign-out.
- **Passkeys:** register, list and delete (SimpleWebAuthn browser), plus a "Sign in with passkey" button. Superadmins must register a passkey before anything else.
- **Devices page:** list sessions and revoke any of them.
- **Playwright:**
  - config, and a server orchestration that runs the API and the web app against the compose services;
  - a helper that reads the OTP from the Mailpit API;
  - a CDP virtual-authenticator helper;
  - tests for OTP sign-in, sign-out, passkey registration plus passkey sign-in, and revoking another session.
- **CI:** an `e2e` workflow (path-filtered) that runs Playwright with the compose services.

## Out of scope

Identity key generation and unlock (WP-08), and projects (WP-14).

## Design notes

- **Dev URL:** browse to `http://localhost:5173`, because WebAuthn RP IDs cannot be IP addresses.
- **Strings:** no literal user-facing strings in JSX. Every string is a message descriptor.
- **Routing:** code-split by route from the start.

## Acceptance

- Vitest covers the refresh middleware: single-flight across concurrent requests, retry once, failure leads to sign-in.
- The Playwright suite is green locally and in CI.
- axe reports zero violations on the sign-in and devices pages.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
