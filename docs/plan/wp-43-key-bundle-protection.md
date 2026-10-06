# WP-43 · Key bundle and session protection

- **Status:** done-with-followups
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

**What exists**

- **Bundle updates, YGG1 §11.5** (`specs/ygg1/README.md`; additive, changelog under Unreleased in `specs/README.md`): `keys(k)` is a canonical encoding of an account's stored keys (public identity, bundle, slots sorted by slot ID, each with kind, `wrapped` and the passkey credential ID), `D(k) = H(keys(k))`, and an update is `SIG("YGG1-BUNDLE" ‖ u8(1) ‖ userId ‖ D(previous) ‖ D(next))` by the stored identity's Ed25519 key. §10 now names bundle updates as the key's second use. Implemented in `packages/crypto/src/bundleUpdate.ts` (`encodeKeys`, `keysDigest`, `bundleUpdateMessage`, `signBundleUpdate`, `verifyBundleUpdate`) and in `yggdrasil_processor.crypto` (`StoredKeys`, `StoredSlot`, `encode_keys`, `keys_digest`, `bundle_update_message`, `verify_bundle_update`), which the server uses. Vectors: `specs/ygg1/vectors/keys-bundle-updates.json` (generated by `gen-key-vectors.ts`; positive, wrong signer, wrong previous, tampered slot and bundle, reversed, other user, bad signature, and invalid encodings), checked in `packages/crypto/tests/keys.test.ts` and `sdk/python-processor/tests/test_crypto_keys.py`.
- **API** (`apps/api/src/ygg_api/auth/keys.py`): once an identity exists, `PUT /v1/me/keys` needs `previous` and `signature` (422 `keys-proof-required`), then `previous` must match (409 `keys-changed`), then the signature must verify over the stored keys' and the sent keys' digests (403 `keys-proof-invalid`), then the public keys must stay (409 `identity-exists`). The replaced keys go to `key_bundle_versions` (migration `0014`), the newest five per account. `restore_keys` (and `ygg-admin restore-keys <email>`, `admin.restore_account_keys`) puts back the newest kept version of the same identity, keeping the current keys as a version in turn (so it toggles), audited `user.keys-restore` in the instance chain; nothing kept is 404 `no-kept-keys`. `reset_identity` now deletes the kept versions and revokes every session of the account.
- **Sessions** (`auth/sessions.py`, `auth/passkeys.py`): `sessions.passkey_id` (migration `0014`, FK `ON DELETE SET NULL`) records the passkey a session was opened with; `DELETE /v1/me/passkeys/{id}` revokes those sessions first (the current one included, if it was one). `POST /v1/me/sessions/sign-out-others` (204) revokes every other session of the account. Spec §4's user-account row names the session's passkey and the kept bundles.
- **Web**: the crypto worker signs changes (`signBundleChange(previous, next)`: both must be this identity's and `next` must open under its bundle key); `saveBundle(queryClient, previous, next)` sends `previous`, `signature` (null `previous` for first-time setup). Every caller passes the bundle it read: `trustThisDevice`, the Security page (add passkey, remove slot, new recovery code), the Passkeys page (the slot is removed before the passkey is deleted, and only while the keys are unlocked). A device slot that fails to open keeps its key; `Unlock.tsx` explains it and offers "Forget this device" (also for a key whose slot the bundle no longer lists). L9: `lockHere` clears the mutation cache, `Unlock.tsx` passes the recovery code through a ref and mutates with the method kind only, `KeySetup.tsx` and the Security page keep codes in component state, never in mutation results. The Security page gains "Sign out everywhere else"; the console's reset dialog says sessions end.
- **Lock during an upload** (unconfirmed item 9): lock listeners now run first and get the reason (`onLock((reason) => …)`). The upload page aborts the run, terminates its ingest workers, drops batches and asset metadata (`UploadRun.dropPlaintext`: the batches' asset IDs go to `abandoned`) and, on a manual Lock, keeps the files, site, plan, mapping and run (`upload/interrupted.ts`; cleared on sign-out). After unlocking the page reads the files again and shows "Locking the keys stopped this upload…"; Resume tombstones the abandoned assets and continues; a series' DICOM geometry re-prepares the complete assets whose metadata was dropped (`UploadRun.assetIds`).

**Regression tests, and what they did on the unfixed code**

- `apps/api/tests/test_auth_keys.py::test_an_email_code_session_cannot_replace_the_keys`: a second OTP session of the same account PUT junk (same public keys, random bundle and slots, `previous` set): **200 OK**, the bundle and every slot replaced. Now 422 `keys-proof-required` unsigned, 403 `keys-proof-invalid` with a random signature or one by another identity; the stored keys are unchanged.
- `test_a_change_without_previous_is_refused`, `test_a_signature_is_good_for_one_change_only`, the rewritten slot and concurrency tests: failed with 422 validation (the API had no `signature` field, and accepted a change without `previous`, as the M1 test shows). `test_signed_changes_keep_the_previous_keys`, `test_restore_keys_*`: failed on import (nothing kept, no command).
- `apps/api/tests/test_auth_sessions.py` (the WP's `test_sessions.py`): after `reset-identity` (console route and command) both of the account's sessions **answered 200** on `/v1/me` and could PUT keys; after deleting a passkey the session it opened **answered 200**; `sign-out-others` was 405. Now 401 everywhere, other accounts and the deleting session unaffected.
- `apps/web/src/crypto/keys.test.ts` (new): after `lockKeys` the mutation cache **still held the recovery code** as variables and data; now empty. `service.test.ts` "keeps the device key when its slot fails to open": the device key **was deleted** (`getDeviceKey` undefined); now kept and still unlocks the real bundle.
- `apps/web/e2e/upload.spec.ts` "a Lock during an upload …", run against the pre-change upload code: the ingest workers **were already gone** after the Lock (KeyGate unmounts the page, which disposed them), but nothing resumed: the upload, its files and run were lost (no notice, the test stopped there). Now the workers end through the lock listener as well, the page reads the files again and resumes to two complete assets, no pending or duplicate asset left.

**L10: the choice.** Replacing the recovery code does **not** rotate the bundle key; the UI is reworded and the limit is in `docs/architecture.md` §16. Rotation would not protect the identity: whoever kept a copy of the old slot (a backup, the operator, the versions kept for `restore-keys`) kept the old bundle beside it, and the old bundle under the old key holds the same identity secret. Rotation would also cost every other device's trust and every passkey slot whose PRF the flow cannot obtain. Only an identity reset retires a compromised code, and the dialog says so. The E2E test checks that the old code no longer unlocks the current keys and that the dialog states the limit.

**Verification** (all run in this session)

- `make check`: green (pytest 897 passed, 2 skipped; web 314, crypto 196, specs 308, and the other suites).
- `make gen`: no drift.
- `make e2e` (local, on the accumulated `ygg_e2e` database), first run: 65 passed, 2 skipped, 1 failed: `members.spec.ts` "a changed key waits…", whose member reloaded after `reset-identity` and now lands on sign-in (the reset ends sessions); the spec signs in again, and the file passed (4 passed). Second full run: 65 passed, 2 skipped, 1 failed: `a11y-routes.spec.ts` "axe on every console route" timed out at 3 minutes on the audit-log page; run alone it passed in 1.8 minutes. That is the known slowdown from the database accumulating runs (WP-53), not this WP's code.
- Targeted runs: `keys.spec.ts` 9 passed (6 tests, 4 new), `passkeys.spec.ts`, `devices.spec.ts`, `upload.spec.ts` (with the new Lock test) and `requests.spec.ts` passed.

**Deviations and decisions**

- `previous` stays the `updatedAt` timestamp (for the 409); the signature binds the digest of the stored keys instead, so it covers the exact state and needs no timestamp encoding.
- Deleting a passkey revokes only the sessions it opened (the WP's first option); sessions from before this WP have no `passkey_id` and are not ended by it.
- Keys an operator restores are only those of the current identity; a reset deletes the kept versions (they could never be restored, and they would keep old slots around).
- A locked user deleting a passkey keeps its key slot (the change cannot be signed); the slot shows on the Security page without a name.
- Across a manual Lock the tab keeps the user's plan (pseudonyms, forms, mapping) with the file handles: they are the user's own input, not data decrypted with the keys. De-identified bytes, metadata derived with the project's keys, the de-identification secret and the review results are dropped.

**Follow-ups**

- The kept key versions have no age limit, only a count (five).
- Autosave on Lock (WP-51) should reuse `onLock`'s reason and its new order (listeners before the worker locks).
- WP-53's input "Deleting a passkey there already removes its slot" now holds only while the keys are unlocked (the change is signed); adding the slot from the Passkeys page needs the same `saveBundle(queryClient, latest, next)`.

**Gotchas**

- Accounts set up directly in the database with a bundle but no slots (the API test fixture `give_identity`) cannot be changed through the API any more: the stored keys must encode (1 to 16 slots). Tests insert a slot row instead.
- `onLock` listeners run before `worker.lock()`; a listener must not wait on the worker.
