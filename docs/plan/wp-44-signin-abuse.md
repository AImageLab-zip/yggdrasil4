# WP-44 · Sign-in abuse resistance

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-A)
- **Depends on:** WP-43
- **Spec:** §9 (passwordless email OTP); `docs/architecture.md` §6, §17
- **Findings:** M9, L2, L13, L14, L15, I4 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

Email codes cannot be brute-forced over time, a third party cannot lock someone out of sign-in, address variants do not bypass limits, rate limits see real client addresses, and the OTP endpoint does not reveal which accounts exist.

## Inputs from earlier WPs

- **M9 (medium).** `apps/api/src/ygg_api/auth/otp.py:161-164, 203-231` count attempts per challenge only; `settings.py:127-140` allow 5 codes per hour per email; `auth/sessions.py:73-74` (`client_ip`) keys per-IP limits on the full IPv6 address. That is about 25 guesses an hour, 219,000 a year: roughly a 20 % chance a year against one passkey-less account, in parallel across accounts; rotating addresses inside an IPv6 /64 bypasses the per-IP limit. The concurrency path is sound (14 concurrent wrong guesses gave exactly 5 attempts; a double use gave one 200).
- **L2, verified.** `otp.py:164-177`: a new request voids the outstanding code, and the per-email limit counts anyone's requests. In the API test, after an attacker's request from another IP the victim's code gave 400 `otp-invalid` and the victim's next request 429.
- **L13, verified.** `auth/users.py:15-24` accepts `a(1)@x.org`, `"x"<a@evil.co>` and `a,b@x.org`. Variants of one mailbox bypass the per-email limits (verify-email mail bombing; the per-email limit on project requests), and a stored address can differ from where mail goes (delivered to Mailpit).
- **L14, verified.** `deploy/compose.yml:68-71`: behind Docker's userland proxy every client reaches the API as the bridge gateway (`X-Forwarded-For: 172.26.0.1` with the real Caddy image); behind one NAT every client shares the per-IP limit.
- **L15, verified.** `otp.py:166-194`: `POST /v1/auth/otp` takes a median 9.7 ms for existing accounts and 6.3 ms for absent ones (30 accounts), contradicting arch §6 ("identical responses").
- **I4 (dev only).** uvicorn's default proxy-header handling behind the Vite proxy lets local clients spoof `X-Forwarded-For`.

## Scope

- **Failed verifications per email across codes:** a daily budget with growing delays (not a hard lock, which would reopen L2); passkey sign-in is unaffected. Consider 8-digit codes; record the resulting guess bound in arch §6.
- **IPv6:** per-IP limits key IPv6 clients on their /64 (IPv4 on the address).
- **Lockout (L2):** a new request no longer voids live codes (keep the last few, each with its own attempts); the per-email request limit is per (email, client network), with a higher global per-email ceiling.
- **Email grammar (L13):** a strict dot-atom grammar with a `parseaddr` round-trip; reject comments, display names, quotes and lists; lower-case the domain. Check existing rows with a migration-time query and report any that fail.
- **Client addresses (L14):** document how to keep real client IPs (IPv6 on the compose network, or Caddy publishing ports without the userland proxy) in the install guide and `.env.example`; check `trusted_proxies` in the Caddyfile and the API's forwarded-header trust together.
- **Timing (L15):** both paths do the same work: always enqueue the job, and let the job decide whether there is an account to mail.
- **I4:** `make dev-api` trusts forwarded headers only from the Vite proxy.

## Out of scope

Key bundle protection and session revocation (WP-43). Cookie names (WP-38).

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- `apps/api/tests/test_otp.py`:
  - **lockout:** the victim's code still verifies after an attacker's request from another network, and the victim can still request a code (before: 400, then 429);
  - **budget:** after the daily budget of failed verifications across several codes, further verifications are delayed or refused while a passkey sign-in still works;
  - **IPv6:** requests from two addresses in one /64 share a limit; from two /64s they do not;
  - **variants:** `a(1)@x.org`, `"x"<a@evil.co>` and `a,b@x.org` are 422;
  - **enumeration:** both paths enqueue exactly one job and run the same number of queries (assert structurally rather than by timing), and a timing check over 30 accounts shows medians within 1 ms (marked opt-in if noisy).
- `deploy/smoke.sh` (or `e2e-prod`): the API sees the client address Caddy received, not the bridge gateway, in the documented layout.
- `make check` and `make e2e` (`sign-in.spec.ts`, `requests.spec.ts`) are green.

## Handoff notes

*Written by the session that executes this WP.*
