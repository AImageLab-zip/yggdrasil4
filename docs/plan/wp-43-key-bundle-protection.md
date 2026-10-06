# WP-43 · Key bundle and session protection

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-A)
- **Depends on:** WP-38 (cookie names)
- **Spec:** §8 (keys and recovery), §9 (sessions); `specs/ygg1/README.md` §11; `docs/architecture.md` §4.7, §6, §16
- **Findings:** M1, L9, L10, L11 and unconfirmed item 9 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

A session obtained by email code alone cannot replace or wipe someone's key bundle; locking forgets the recovery code; replacing the recovery code really retires the old one; an identity reset or a lost passkey ends the sessions it should.

## Inputs from earlier WPs

- **M1 (medium), verified.** `apps/api/src/ygg_api/auth/keys.py:127-170` (`put_keys`): `previous` is optional (WP-37), there is no proof of key possession, and `CurrentAuth` accepts OTP sessions of non-superadmins. A mailbox thief signs in by email code and PUTs the same public keys with a random bundle and random slots (the API test returned 200 and every slot was replaced). The victim's trusted browser then fails to unlock and `apps/web/src/crypto/service.ts` `open()` (device branch) runs `deleteDeviceKey` on any `Ygg1Error`. The identity is lost; recovery needs a superadmin reset and an admin re-share. The threat model says the mailbox "gives an empty account".
- **L9, verified.** The recovery code survives Lock in TanStack's mutation cache: `keys/Unlock.tsx:131`, `pages/Security.tsx:145`, `keys/KeySetup.tsx:83` pass it as mutation variables, and `crypto/keys.ts` `lockHere` removes only the `KEYED` queries.
- **L10 (read only).** `apps/web/src/crypto/service.ts:811-817`: replacing the recovery code re-wraps the same bundle key (BK); the UI promises that "the old one stops working" (`apps/web/src/i18n/en.json:1026, 1032`). The old code still opens any retained copy of the old slot (a backup, or an operator), and through it BK and the identity.
- **L11 (read only).** `auth/keys.py:94-130`, `instance/users.py:267-277` and `auth/passkeys.py:243-254`: sessions survive an identity reset and a passkey removal; the first `PUT /v1/me/keys` after a reset sets the identity.
- **Unconfirmed 9:** a Lock during an upload may leave ingest workers holding plaintext.
- YGG1 part 2 has gained only additive sections since `specs-v1.0.0` (§10.1–§10.4). A new signature purpose is additive too.

## Scope

- **Proof for bundle changes (M1):** once an identity exists, `PUT /v1/me/keys` requires `previous` and an Ed25519 signature by the stored identity key over a domain-separated message binding the user ID, `previous`, and the hash of the new public keys, bundle and slots. Specify it as a new additive YGG1 section (§11.5, "Bundle updates"), with TypeScript vectors (`keys-bundles.json` or a new vector file) and the `specs/README.md` changelog (Unreleased). Changing the public keys themselves stays the reset path (admins re-share after safety codes).
- **History:** keep the previous bundles (a table with the last few versions) and a `ygg-admin restore-keys <email>` that restores the previous one, audited.
- **Device keys:** a device slot that fails to open is not deleted; the app says so and offers "Forget this device" explicitly.
- **L9:** `lockHere` (and sign-out) clears the mutation cache; the code is not kept as mutation variables or results (pass it through a ref and clear it).
- **L10:** replacing the recovery code rotates BK: re-seal the bundle under a new BK and re-wrap the slots this browser can (its device slot; passkey slots whose PRF the same flow obtains); the slots it cannot re-wrap are removed and listed to the user before they confirm. If that cost is judged unacceptable, reword the UI and add the limit to arch §16 instead; record the choice.
- **L11:** an identity reset (`ygg-admin reset-identity`, the console action) revokes every session of the account; deleting a passkey revokes the sessions it created (or all others); the Security page gets "Sign out everywhere else".
- **Unconfirmed 9:** Lock terminates the upload's ingest workers and drops their buffers; the upload resumes after unlocking by re-reading the files.

## Out of scope

OTP rate limits and enumeration (WP-44). Superadmin session revocation in the console (WP-75). The device-key exposure to same-origin script (L1, documented in WP-50).

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- `apps/api/tests/test_keys.py`: a second, OTP-only session of the same account PUTs junk with the same public keys and is refused (before: 200, every slot replaced); a PUT without `previous` is 422; a correctly signed PUT is 200 and the previous bundle is kept; `restore-keys` brings it back.
- `packages/crypto` vectors for the bundle-update signature (positive and wrong-signer, wrong-previous, tampered-slot negatives).
- Web Vitest: after `lockHere`, the mutation cache holds no recovery code (the review's probe found it there); a device slot that fails to open leaves the device key in IndexedDB.
- Web Vitest or E2E: after replacing the recovery code, the old code cannot open the new bundle (L10), or the reworded UI and the arch §16 limit are in place.
- `test_sessions.py`: `reset-identity` revokes every session of the account; deleting a passkey revokes the sessions it created; "sign out everywhere else" leaves only the current session.
- E2E (`keys.spec.ts`, `passkeys.spec.ts`, `devices.spec.ts`) pass with the new flows; a Lock during an upload leaves no ingest worker running.
- `make check` is green; `make gen` has no drift.

## Handoff notes

*Written by the session that executes this WP.*
