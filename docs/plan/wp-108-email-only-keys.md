# WP-108 · Sign-in by email code only: no recovery codes, start over, device approval

- **Status:** todo
- **Phase:** 2, unified (owner, 11 October 2026; absorbs item 14, trusted-device approval)
- **Depends on:** WP-79
- **Spec:** §8 (keys and recovery), §9 (sign-in), §4; YGG1 §11 (key bundles and slots), §11.5 (bundle updates), §14 (trust); `docs/architecture.md` §4, §16, §17; `docs/security/threat-model.md`

## Goal

Members sign in with an email code and nothing else to remember. Recovery codes are removed completely (no backward compatibility: full development). Keys unlock on trusted devices and, for those who want one, with a passkey; a new device is approved from a trusted one; a person who lost every device starts over and admins re-share after comparing a safety code.

## Decisions (owner, 11 October 2026)

- Email code sign-in is enough to authenticate; sessions stay long-lived (refresh, idle expiry as today or longer).
- **Recovery codes are removed everywhere:** the `recovery` slot kind, the setup step, the unlock option, the Security page's "New recovery code", `.seed/users.json` codes, the E2E helpers, the docs. No migration or compatibility path; reset development databases.
- Trusted devices (device keys) and passkeys stay; **superadmins must still register a passkey**.
- Whatever replaces the recovery code must not let the server unlock keys: zero knowledge stays.

## Scope

- **First sign-in:** email code → keys created in the crypto worker → this browser trusted automatically (device key slot) → in. No other prompt; adding a passkey is offered, not required.
- **Unlock:** a trusted device unlocks by itself; otherwise a PRF passkey; otherwise the next two flows.
- **Device approval (was item 14 / WP-99):** a new device shows a QR code (and a short code to type); a trusted device of the same account scans it, compares a short verification code shown on both, and re-wraps the keys to the new device (an ephemeral key exchange through the server, which sees ciphertext only); recorded as a signed bundle update (YGG1 §11.5).
- **Start over:** a signed-in user with no way to unlock chooses "I lost my keys: start over": new identity keys, the old bundle replaced; their projects show "Awaiting key"; the existing key-change flow makes admins confirm by safety code before re-sharing (never automatic: known person by email, R1-L5).
- **Notices:** when an account's keys are replaced (start over, `reset-identity`), every other session of the account and the account's email get a notice ("your keys were replaced on …; if this was not you, tell your project admins").
- **Spec and format:** remove the recovery slot from YGG1 §11 (bump per specs/README.md: version, changelog, vectors in both languages, interop), add the device-approval exchange; spec §8 and §9; threat model (the safety code is now the second factor against an email takeover; state it in limits); architecture.
- **Tooling:** `make seed`, `scripts/*.ts`, `ygg-admin` (drop recovery-code assumptions; `restore-keys` re-checked), the E2E suite and fixtures sign in with email codes and device keys; the tour texts and guides.

## Out of scope

Institutional SSO (dropped).

## Acceptance

- No `recovery` code path remains (grep for recovery codes in app, API, SDK, specs, scripts and docs finds only history).
- E2E: first sign-in needs only the email code; a second browser context is approved by QR from the first; a user who starts over gets "Awaiting key" and an admin re-shares after the safety code; the notice reaches the other session and Mailpit; a superadmin is still forced to add a passkey.
- Vectors and the live interop check pass in both languages.
- Guides updated; FormatJS messages (en); axe on changed routes; authz sweep gates for new operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
