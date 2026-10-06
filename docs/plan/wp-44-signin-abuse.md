# WP-44 · Sign-in abuse resistance

- **Status:** done-with-followups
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

**What exists**

- **Code checks** (`apps/api/src/ygg_api/auth/otp.py`): codes have **8 digits** (`CODE_DIGITS`; the contract's `code` pattern, `make gen`, the sign-in and request forms, the e2e and seed code readers). Failed checks are counted per address across codes and networks in `otp_guards` (model `OtpGuard`: HMAC subject, UTC day, failures, `next_at`): `otp_failures_per_day` (10) free per day, then each failure delays the next check by 1 minute, doubling to `otp_failure_max_delay_seconds` (1 hour); a delayed check is 429 `rate-limited` with `Retry-After`, without looking at the code. The guard row is locked first, so checks of one address are serialized. Guess bound (arch §6): about 40 checks a day against at most 3 live codes of 10⁸, about 0.04 % a year per address (before: about 20 %). Passkey sign-in never touches the guard.
- **Lockout (L2):** requests are limited per client network (`otp-request-ip`), per (mailbox, network) (`otp_requests_per_email`) and per mailbox (`otp_requests_per_email_total`, 20). A new request voids only the live codes with the same `otp_challenges.network_tag` (HMAC of the client network); the newest `LIVE_CODES` (3) stay live, a check tries each, a wrong guess counts against each (so each code still has 5), and a match voids the others.
- **Client networks** (`auth/sessions.py`: `client_network`, replacing `client_ip`): IPv4 address, IPv6 /64, IPv4-mapped as IPv4. Used by every per-IP limit (OTP, passkey options, project requests).
- **Addresses (L13)** (`auth/users.py`): `normalize_email` is a dot-atom local part (at most 64) and a host name of two or more labels (not all-digit TLD), lower-cased whole, plus a `parseaddr(strict=True)` round trip; `mailbox_key` strips `+tag` for the per-address limits (OTP requests, the failure guard, project requests per email). Migration `0015` (`otp_guards`, `network_tag`) logs the IDs of `users` and `project_requests` rows whose address the grammar refuses (a frozen copy of the grammar, `check_addresses`); stored rows are not changed.
- **Equal work (L15):** `POST /v1/auth/otp` always stores a code and queues `auth.send_otp_email`; the job mails sign-in codes only when the address has an account (`jobs.session()`), and logs "Sign-in code not sent: no account" otherwise.
- **Client addresses (L14):** `deploy/compose.ipv6.yml` (IPv6 subnet `YGG_PROXY_SUBNET6` on `proxy`, both subnets in `YGG_FORWARDED_ALLOW_IPS`; the overlay repeats the IPv4 subnet because an overlay's `ipam.config` list replaces the base one). The install guide's new "Client addresses" section, `.env.example`, comments in `compose.yml` and the Caddyfile (Caddy trusts no forwarded header; `trusted_proxies` behind a balancer). Smoke: `deploy/smoke-client-address.py` runs as `client-probe` (`compose.smoke.yml`, profile `probe`) on a network `client` where Caddy also sits, signs in with a spoofed `X-Forwarded-For` and prints the session's network; `smoke.sh` fails unless it is the probe's `/24`. `YGG_SMOKE_IPV6=1 deploy/smoke.sh` adds the IPv6 overlay.
- **I4:** the Vite proxy (`apps/web/vite.config.ts`) drops `Forwarded` and `X-Forwarded-Proto` and sets `X-Forwarded-For` to the connection's address; `make dev-api` and `apps/web/e2e/api.sh` pass `--proxy-headers --forwarded-allow-ips 127.0.0.1`.
- **Docs:** `docs/architecture.md` §6 (the OTP rules and the guess bound), §15 #10 (8 digits instead of spec §9's 6), §17 (Caddy's trust, the probe, client addresses).

**Regression tests, and what they did on the unfixed code** (`apps/api/tests/test_auth_otp.py`; the WP named `test_otp.py`, the existing file is `test_auth_otp.py`)

- `test_another_networks_requests_neither_void_nor_block_the_victims_code` (lockout): after two requests from another network, the victim's code gave **400** `otp-invalid` (the review's L2). Now 200, the victim's next request 202, and the other network has its own limit (202, then 429).
- `test_failed_verifications_across_codes_are_delayed_but_passkeys_still_work` (budget): 11 failures over three codes from three networks, then the correct code of the newest gave **200**. Now 429 with `Retry-After` ≤ 60, a passkey sign-in still 200, after the delay one more failure gives a longer wait (120 s), and after that the code verifies.
- `test_ipv6_clients_are_limited_per_64`: a second address in the same /64 got **202** after the first used up the limit. Now 429, and another /64 gets 202.
- `test_address_variants_are_refused` (12 cases, including `a(1)@x.org`, `"x"<a@evil.co>`, `a,b@x.org`): all but the two with spaces got **202**. Now 422 on `/body/email`. `test_subaddresses_share_the_per_email_limits`: `+tag` variants got **202** past the limit; now 429. `test_plain_addresses_are_accepted_and_lower_cased` failed with "no code queued" (an absent account got no job).
- `test_requests_for_absent_accounts_do_the_same_work` (enumeration): the known address ran `INSERT, INSERT, SELECT, UPDATE, INSERT` and queued a job, the absent one `INSERT, INSERT, SELECT` and **no job**. Now both run the same statements and queue one job each, and after running the worker Mailpit holds one message for the known address and none for the absent one (only this test's messages are deleted). `test_request_timing_does_not_reveal_accounts` (opt-in, `YGG_PERF=1`, 30 accounts and 30 absent addresses, alternating): three runs gave medians of 7.89 / 8.47, 10.58 / 10.54 and 10.34 / 10.92 ms (known / absent), all within 1 ms; not run on the unfixed code (the review measured 9.7 / 6.3 ms).
- `apps/api/tests/test_migrations.py::test_0015_reports_stored_addresses_the_grammar_refuses`: new (`check_addresses` lists a stored `"x"<a@evil.co>` and not `ok@example.org`).
- **I4**, by hand (API on :8191 with the new flags, Vite on :5191): 35 OTP requests through Vite, each with a different spoofed `X-Forwarded-For`. With the old `vite.config.ts` all 35 were **202** although 127.0.0.1's limit was already used up (the spoofed addresses counted); with the new one, 202 thirty times, then 429.
- **L14**, smoke: the probe passed (`172.30.38.0/24`). With the API's trust broken on purpose (`YGG_FORWARDED_ALLOW_IPS=127.0.0.1` in a temporary overlay edit, reverted) it failed, reporting `172.30.37.0/24`, Caddy's network. On the old code the probe would pass too: Caddy and the API already agreed; the gap was the host layout, which this WP documents and gives an overlay for. An experiment on this machine (Docker 29.8.1) confirmed the collapse: a container reaching a published port through the host's address arrived as the target network's gateway.

**Verification** (all run in this session)

- `make check`: green (pytest 916 passed, 3 skipped; web 314 and the other suites). `make gen`: no drift.
- `deploy/smoke.sh` (images rebuilt): probe passed, Playwright 18 passed. `YGG_SMOKE_IPV6=1 YGG_SMOKE_BUILD=0 deploy/smoke.sh`: probe passed, 18 passed.
- `make e2e` (local, accumulated `ygg_e2e`): 65 passed, 2 skipped, 1 failed: `a11y-routes.spec.ts` "axe on every console route, with content" timed out at 3 minutes in axe; run alone it passed (1.8 minutes). That is the known slowdown of the accumulated database (WP-53), as in WP-43. `sign-in.spec.ts` (4) and `requests.spec.ts` (4) passed in the full run.

**Deviations and decisions**

- **8-digit codes** (arch §15 #10): spec §9 says 6. Under the same budget 6 digits would leave about 4 % a year.
- **The whole address is lower-cased**, not only the domain as the WP says: local-part case variants would otherwise be separate accounts and separate limit subjects.
- **Subaddresses** (`a+x@`) count as their base address in the per-address limits and the failure guard (part of the WP's goal, "address variants do not bypass limits"); they stay distinct accounts.
- **The failure guard is per mailbox and purpose-independent**, so failed verify-email checks also delay sign-in codes of the address. Its state is a row per address (not a `rate_limit_counters` window), since it needs a daily count and a delay.
- **A delayed check commits** (the per-IP counter counts it) and does not look at the code.
- **The trade-off of a per-address budget:** whoever keeps failing checks for an address delays that address's code sign-in (up to an hour between checks); it is not a lock, and passkeys are unaffected. Every per-address guess limit has this property; the WP chose delays over a lock.
- **Client-address layout:** IPv6 is an overlay, not the default, because an IPv6-enabled network fails to start on hosts without IPv6 (or Docker before 27). The documented alternative is Docker's `"userland-proxy": false`. The smoke probe tests the Caddy-to-API chain with a client that reaches Caddy directly; from the host itself, clients always arrive as the gateway.

**Follow-ups**

- Stored addresses that fail the new grammar are only reported by migration `0015`; nothing fixes them, and `ygg-admin` commands cannot address them (they normalize first).
- Code requests for addresses without an account now leave the address in `otp_challenges` (until the cleanup after expiry) and in the queued job's arguments (until the purge of finished jobs after 72 hours), as verify-email requests already did. Consider storing an HMAC there if that matters.
- The CI smoke runs the IPv4 layout only; the IPv6 overlay was run locally. No test covers a real IPv6 client or a host without the userland proxy.
- Spec §9 still says 6 digits (the deviation is recorded in arch §15).

**Gotchas**

- API tests that need several codes for one address hit the per-network request limit (3 in the tests): use several client IPs or delete `rate_limit_counters`, as the budget test does. A test with more than 10 failed checks for one address hits the delay; `otp_guards.next_at` can be moved into the past.
- `queued_code` now finds a job for absent accounts too; whether mail went out is decided by the job.
- `client_ip` is gone: use `client_network` for rate limits; `ip_prefix` (sessions, /24 and /48) is unchanged.
- A compose overlay's `ipam.config` replaces the base list: repeat the IPv4 subnet in any overlay that adds one.
