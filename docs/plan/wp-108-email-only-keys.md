# WP-108 · Sign-in by email code only: no recovery codes, start over, device approval

- **Status:** done-with-followups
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

**What exists now**

- **Format (YGG1 1.4, contracts release 1.5.0):** the `recovery` slot kind and `key-slot-recovery` are withdrawn (§11.2, §11.3; the §11.5 encoders of both languages reject the kind); device approval is §11.6 with the HPKE purpose `device-approval` (§6.1). `packages/crypto/src/approval.ts` (`approvalCommitment`, `checkApprovalCommitment`, `approvalCode`, `sealApproval`, `openApproval`) and `openBundle` in `bundle.ts`. Vectors: `keys-bundles.json` without the recovery slot, `keys-bundle-updates.json` (a second device's slot; `invalid[]` gains `withdrawn-recovery-kind`), new `keys-device-approval.json` (TypeScript checks all of it; Python the commitment and the HPKE part, `test_crypto_keys.py`). `@scure/bip39` is gone from the workspace; `uqr` (QR encoding) is new in the web app.
- **API:** migration 0029 (recovery slots deleted, `ck_key_slots_kind` without it, `users.keys_replaced_at` and `keys_replaced_session`, table `device_approvals`). `auth/approvals.py`: `POST /v1/me/device-approvals` (new device: client-chosen UUIDv7 ID and commitment; answers an 8-character Crockford base32 code; 10 minutes; at most 5 pending), `POST …/lookup` (by code), `GET …/{id}`, `POST …/{id}/nonce` (another session, once), `POST …/{id}/reveal` (the requesting session, after the nonce; the commitment is checked), `POST …/{id}/approve` (the session that sent the nonce, after the reveal), `DELETE …/{id}`; housekeeping deletes expired rows. `auth/keys.py`: `POST /v1/me/keys/start-over` (new identity with `previous`, unsigned; runs `reset_identity(…, started_over_in=session)`, which keeps the account's sessions). `reset_identity` now also deletes pending approvals, sets `keys_replaced_*` and queues `auth.send_keys_notice` (`auth/notices.py`) whenever an identity existed. `GET /v1/me` has `keysReplacedAt` for sessions that began before a replacement, except the one that started over. Authz sweep gates for the eight new operations (all `Gate.USER`).
- **Web:** `keys/KeySetup.tsx` sets up without a prompt (worker `setUp`: device slot, plus a handed-over passkey output); `keys/Unlock.tsx` offers this device, a passkey, "Approve from another device" (`keys/AskApproval.tsx`, QR code `keys/QrCode.tsx` of `/security?approve=<code>`) and "I lost my keys: start over" (`keys/StartOver.tsx`); the Security page has "Approve a new device" (`keys/ApproveDevice.tsx`, the `approve` search parameter fills the code) and no recovery code; `keys/KeysReplaced.tsx` (polled in `shell/Layout.tsx`) shows the notice, locks the tab once per replacement and refetches the bundle; `KeyGate` treats keys of another identity as locked. Worker (`crypto/service.ts`): `setUp`, `startOver`, `askApproval`, `revealApproval`, `finishApproval`, `dropApproval`, `answerApproval`, `checkApproval`, `approve`; `startSetup`, `finishSetup`, `newRecoveryCode` and the `recovery` unlock method are gone. `RecoveryCode.tsx` is deleted. Tours `key-setup`, `unlock`, `security` rewritten.
- **Tooling:** `.seed/users.json` holds `{ userId, deviceSlot, deviceKey }` per account (raw AES-GCM key, base64); `scripts/seed/project.ts` (`importDeviceKey`, `person`) unlocks with it. E2E: `Account.device`, `seededDevice`, and in `helpers.ts` `holdDeviceKey` (puts the key into the browser's `ygg-keys` store), `signInWithDevice`, `unlockWithDeviceKey`, `unlockHere` (after a page load or a Lock), `unlockAgain`, `approveDevice`; `setUpKeys` now just waits for the start page.

**Deviations and decisions**

- The QR code carries a link to the trusted device's Security page with the code, not raw key material: a phone's camera app opens it, so the app needs no scanner. Both paths (QR and typed code) use the same commit-then-nonce-then-reveal protocol and 6-digit comparison, so the server cannot steer the codes (§11.6).
- Starting over keeps the account's other sessions (an operator's reset still ends them all), so the notice reaches them; the notice locks the old identity's keys in those tabs. The notice's per-browser state (locked once, dismissed) is a timestamp in localStorage.
- Development data has no compatibility path: on an existing development database `make seed` stops with "reset the development database" when the accounts' keys do not match `.seed/users.json` (drop the `ygg` database or its volume, `make dev-up`, `make seed`). The user's play instance (`ygg_play`) was not touched.
- `restore-keys` re-checked: it restores versions of the same identity only; starting over deletes the kept versions as a reset does.

**Follow-ups**

- The approval and the notice poll (1.5 s while waiting, 60 s for the notice); a push channel would be quicker but is not needed.
- `make smoke` and `deploy/restore-drill.sh` were updated (device key instead of recovery code) but not run in this session.
- The landing page's wording was updated in place; the redesign is WP-109.

