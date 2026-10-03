# WP-05 · Auth and identity backend

- **Status:** todo
- **Phase:** 0 — Foundations
- **Depends on:** WP-04
- **Spec:** §2, §8 (unlocking keys), §9, §13 (users); `docs/architecture.md` §6

## Goal

Passwordless sign-in (email OTP and passkeys), sessions with rotating refresh tokens, and storage for each user's public keys and encrypted key bundle.

## Scope

- **Users:**
  - normalized unique email, status (`active | suspended`), `is_superadmin`, timestamps, last sign-in;
  - identity public keys (X25519, Ed25519, fingerprint, `key_generation` counter for resets);
  - the key bundle and its slot list, opaque to the server.
- **OTP:**
  - `POST /v1/auth/otp`, with purpose `sign-in` or `verify-email` (`verify-email` is for project requests, WP-32);
  - `POST /v1/auth/otp/verify`.
  - 6 digits, HMAC-SHA256 with a server pepper, valid 10 minutes, single use, 5 attempts.
  - Rate limits per email and per IP, with state in Postgres.
  - Responses are uniform, and sign-in codes are sent only to existing users.
- **Email:** sent by a Procrastinate job over SMTP, as plain text plus simple HTML. Development uses Mailpit.
- **Sessions:**
  - an opaque access token (10 minutes) and a rotating refresh token, both stored hashed;
  - the previous refresh token keeps about 30 s of grace; reuse after that revokes the session;
  - cookies are HttpOnly, Secure, SameSite=Strict; the refresh cookie is scoped to the path `/v1/auth`;
  - `POST /v1/auth/refresh` and `POST /v1/auth/logout`;
  - an Origin-check middleware on unsafe methods.
- **Devices:** `GET /v1/me/sessions` (user agent, created, last seen, coarse IP) and `DELETE /v1/me/sessions/{id}`.
- **Passkeys** (py_webauthn 3):
  - registration and authentication ceremonies, using discoverable credentials;
  - list and delete credentials;
  - store whether the authenticator reported PRF support;
  - passkey sign-in as an alternative to OTP.
- **Superadmins:**
  - a superadmin session without a passkey can only register one;
  - once registered, a passkey is required to sign in.
- **Keys:**
  - `PUT /v1/me/keys` sets the identity public keys and the bundle. The first set is free; replacing them goes through the reset flow (WP-32) or a slot update that keeps the same identity.
  - `GET /v1/me/keys`;
  - `GET /v1/users/{id}/public-keys` for other members' clients.
- **CLI:** `ygg-admin create-superadmin <email>`.
- **Housekeeping:** the auth dependency enforces suspension. A periodic job cleans expired OTPs and sessions.

## Out of scope

- UI (WP-07, WP-08).
- Memberships (WP-10).
- The superadmin identity-reset action (WP-32); this WP only models `key_generation`.

## Design notes

- The WebAuthn RP ID and origin come from settings; development uses RP ID `localhost` with origin `http://localhost:5173`.
- Check `Secure` cookies over plain-HTTP `localhost` in WP-07's E2E test. Browsers treat localhost as a secure context.
- The pepper, token TTLs and rate limits are settings. Tests use fixed values.

## Acceptance

- **OTP tests:** happy path, expiry, the 5-attempt lockout, reuse, the per-email and per-IP limits, and the same response for an unknown email.
- **Session tests:**
  - refresh rotation, the grace window, and reuse revoking the session;
  - logout and session revoke;
  - the Origin check.
- **Passkey tests:** registration and authentication with a software authenticator or recorded fixtures, and superadmin passkey enforcement.
- **Key and account tests:** a suspended user is blocked, and the bundle round-trips.
- The OTP email arrives in Mailpit; the test reads it through the Mailpit API.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

_To be written by the session that executes this WP._
