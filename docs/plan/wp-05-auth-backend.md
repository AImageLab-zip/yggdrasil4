# WP-05 · Auth and identity backend

- **Status:** done-with-followups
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

**What exists** (`apps/api/src/ygg_api/`)

- **`auth/models.py`** (migration `0002`):
  - `users`: normalized unique `email`, `status` (`active | suspended`), `is_superadmin`, `last_sign_in_at`, and the identity columns `x25519_public`, `ed25519_public`, `key_bundle` (all null or all set, a check constraint), `key_generation`, `keys_updated_at`;
  - `key_slots`: primary key `(user_id, id)` with the client's slot ID, `kind`, `wrapped`, `credential_id`;
  - `otp_challenges`, `rate_limit_counters`, `sessions`, `access_tokens`, `passkeys`, `webauthn_challenges`.
  - Enum columns are text plus a named check constraint (`_enum` + `_one_of`); `sa.Enum(create_constraint=True)` makes autogenerate emit duplicate constraints.
- **`auth/users.py`:** `normalize_email` (trim, lowercase, basic shape, ≤254), the `Email` body type, `find_user`, `get_or_create_user` (WP-10 and WP-32 create accounts with it), and the `Me` model.
- **`auth/sessions.py`:** tokens and cookies; `start_session`; the dependencies `SignedIn` (any valid session) and `CurrentAuth` (also refuses a superadmin's passkey-less session with `passkey-required`, **use it by default**); both enforce suspension (`account-suspended`). Routes `POST /v1/auth/refresh`, `POST /v1/auth/logout`, `GET /v1/me`, `GET /v1/me/sessions`, `DELETE /v1/me/sessions/{id}`.
  - Cookies are `ygg_access` (path `/v1`, max-age = access TTL) and `ygg_refresh` (path `/v1/auth`, max-age = idle TTL), both HttpOnly, Secure and SameSite=Strict.
  - Access tokens are rows of their own, so a session can hold several at once. Within the grace window the previous refresh token yields a new access token and **no** refresh cookie, because the browser already holds the new one. After the window it revokes the session (`refresh-token-reused`) and clears both cookies.
  - A session ends after `session_idle_ttl_seconds` without a refresh. `last_seen_at` and `ip_prefix` (IPv4 /24, IPv6 /48) change only on sign-in and refresh.
- **`auth/otp.py`:** `POST /v1/auth/otp` (always 202, empty body) and `POST /v1/auth/otp/verify`.
  - The verify response is discriminated on `purpose`: `{purpose: "sign-in", user}` or `{purpose: "verify-email", verificationToken, expiresAt}`.
  - The code hash is HMAC-SHA256 with a key derived from the pepper, over purpose, email and code. A new code replaces the earlier one for the same address and purpose.
  - Every failure (wrong, expired, burnt, unknown address) is `otp-invalid`. A wrong guess is committed before the error.
  - Rate limits: `otp-request-ip` and `otp-email` on requests, `otp-verify-ip` on checks.
  - **`redeem_email_verification(db, token) -> email | None`** is single use and valid for 1 hour; it is for WP-32.
  - The `auth.send_otp_email` job carries the code AES-GCM-sealed under a pepper-derived key, so the Procrastinate tables and logs never hold a plaintext code. It retries 4 times, 15 s apart.
- **`auth/passkeys.py`:**
  - Registration: `POST /v1/me/passkeys/options`, then `POST /v1/me/passkeys`, both open to `SignedIn`.
  - `GET /v1/me/passkeys` and `DELETE /v1/me/passkeys/{id}`.
  - Sign-in: `POST /v1/auth/passkey/options` (rate-limited per IP), then `POST /v1/auth/passkey/verify`.
  - The options are py_webauthn's JSON (`options_to_json_dict`) inside `{challengeId, options}`, ready for SimpleWebAuthn's `optionsJSON`.
  - Credentials are discoverable and user verification is required; the challenge lives 5 minutes and is consumed on first use. `prf` records `clientExtensionResults.prf.enabled`; `userHandle` must equal the user ID bytes.
- **`auth/keys.py`:** `PUT /v1/me/keys`, `GET /v1/me/keys` (`keys-not-set` when empty) and `GET /v1/users/{id}/public-keys`.
  - The PUT sets the identity when there is none (`key_generation += 1`). Otherwise it must carry the same public keys and replaces the bundle and slots; different keys answer `identity-exists` (409).
  - Bytes are standard padded base64, as in `specs/common`. Slot IDs must be UUIDv7; `credentialId` is required for, and only for, `passkey-prf` slots. Slots are not tied to registered passkeys: a deleted passkey's PRF still works client-side.
  - `fingerprint` is lowercase hex SHA-256(`x25519 ‖ ed25519`), computed on read.
- **`auth/ratelimit.py`:** `hit(db, settings, kind, subject, limit)`: a fixed window in Postgres; buckets are an HMAC of the subject, so no emails or IPs are stored. It answers 429 `rate-limited` with `Retry-After`.
- **`auth/housekeeping.py`:** periodic `auth.cleanup` (every 15 min) deletes expired codes (unless a verification grant is live), ceremonies, old rate windows and expired access tokens, plus sessions that ended more than 30 days ago.
- **`origin.py`:** `OriginCheckMiddleware`: POST, PUT, PATCH and DELETE need an `Origin` in `web_origins`, else 403 `origin-not-allowed`. It sits inside the request-ID middleware.
- **`mail.py`:** `message()` (text plus HTML) and `send()` (smtplib in a thread; `smtp_security` is `none | starttls | tls`).
- **`schema.py`:** `ApiModel` (camelCase aliases, unknown members rejected, attribute docstrings become descriptions) and `Base64Bytes`.
- **`jobs.py`:** `TASK_MODULES` (the worker imports them) and `jobs.session()`, a DB session inside a running task.
- **`admin.py`:** `ygg-admin create-superadmin <email>` creates or promotes the account; it is idempotent.
- **Settings:** `auth_pepper` (required, ≥32 characters; dev value in `deploy/dev.env`), OTP, rate-limit, token and session TTLs, `webauthn_rp_id` and `webauthn_rp_name` (origins are `web_origins`), and SMTP settings. `app.state.settings` holds the app's settings; routes take them via `AppSettings`.
- **Spec §4** gained a "User account" row listing the new plaintext account columns (the WP-03 follow-up).
- **Tests:** `test_auth_{otp,sessions,passkeys,keys,housekeeping}.py` and `test_admin.py` (41 tests).
  - `tests/webauthn_soft.py` is a software ES256 authenticator ("none" attestation, PRF flag, backup flags).
  - New `conftest` fixtures: `make_client(ip=…, origin=…)`, `client` (now `https://test` with the web `Origin`), `sessionmaker`, `queued_code(email)` (opens the code from the queued job), `create_user(...)` and `sign_in(email=None, **user_fields)`.
  - `FIXED_SETTINGS` pins the auth settings tests rely on. The Mailpit test runs the worker and reads the message through the Mailpit API.

**Commands:** `uv run ygg-admin create-superadmin <email>`.

**Deviations and decisions**

- **Superadmin without a passkey:** the OTP session is restricted; only `GET /v1/me`, the passkey registration routes, `GET /v1/me/passkeys`, refresh and logout work. Registering does not lift the restriction: the next sign-in must use the passkey. While the superadmin has a passkey, a correct OTP answers 403 `passkey-required` (it still spends the code).
- **Sign-in codes for suspended accounts** are sent; verifying answers `account-suspended`, which only the mailbox owner can learn.
- **`GET /v1/me`** was added (not in the WP list) because WP-07 needs it after a reload.
- **The fingerprint** is computed, not stored; specs/ygg1 does not define one. If WP-14 wants it in the spec, define it there as above.
- **Refresh** answers 204 with cookies only.

**Follow-ups**

- **WP-07:**
  - Check that Chrome keeps `Secure` cookies on `http://localhost:5173`.
  - Every POST, PUT and DELETE must come from the web origin. openapi-fetch does this naturally; the Vite proxy forwards `Origin` unchanged.
  - Use `passkeyRequired` from `GET /v1/me` to route a superadmin to passkey registration.
- **WP-08:** use the `PUT /v1/me/keys` semantics above. Re-sending the same public keys with new slots is how slots are added or removed.
- **WP-10:** `GET /v1/users/{id}/public-keys` is open to any signed-in user for now; restrict it to co-members (or invitees) if wanted. Create invited accounts with `get_or_create_user`.
- **WP-29:** the processor API uses bearer tokens and sends no `Origin`. Exempt its path prefix in `OriginCheckMiddleware`, or skip the check for requests without cookies.
- **WP-32:**
  - Identity reset: null `x25519_public`, `ed25519_public` and `key_bundle`, and delete `key_slots`; the next `PUT /v1/me/keys` increments `key_generation`.
  - Suspension: set `status`; existing sessions stop at once.
  - Sign-in history: read `sessions` (kept 30 days after they end) and `users.last_sign_in_at`.
  - Project requests: `redeem_email_verification`.
- **WP-36:** run uvicorn with `--proxy-headers` and trusted `--forwarded-allow-ips`, or the client IP (rate limits, `ip_prefix`) is the proxy's. Set a real `YGG_AUTH_PEPPER`, `YGG_WEBAUTHN_RP_ID`, `YGG_WEB_ORIGINS` and SMTP settings.

**Gotchas**

- **Tests run over `https://test`** because httpx's cookie jar withholds `Secure` cookies over http. Tests that replay a cookie build a fresh client with an explicit `Cookie` header.
- **Within one test, IP rate limits count across clients that share an IP**; use `make_client(ip=…)` to separate them. The limits in tests are `FIXED_SETTINGS`, not `deploy/dev.env`.
- **py_webauthn 3** has no PRF support; the browser adds `extensions.prf`. `options_to_json_dict` gives SimpleWebAuthn's JSON shapes.
- **SQLAlchemy 2.1** deprecates `Row.tuple()`; unpack rows directly.
- **`jobs.app.run_worker_async(wait=False)`** in a test also runs any queued `auth.cleanup` and email jobs; the email job needs Mailpit.
