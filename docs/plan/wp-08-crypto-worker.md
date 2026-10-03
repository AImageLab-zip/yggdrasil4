# WP-08 · Crypto worker and key unlock

- **Status:** done-with-followups
- **Phase:** 0 — Foundations
- **Depends on:** WP-03, WP-07
- **Spec:** §8 (unlocking and recovering keys, honest limits), §9 (key generation after first sign-in); `docs/architecture.md` §4.2, §4.7

## Goal

All private keys live in one Web Worker. Users create their identity at first sign-in and unlock it on any device with a passkey (PRF), a trusted device key or their recovery code.

## Scope

- **Crypto worker** (`apps/web/src/crypto/`):
  - a typed RPC (Comlink or a small typed `postMessage` layer) covering lock state, identity operations, and the hooks later WPs extend (open wraps, derive keys, decrypt);
  - private keys never leave the worker.
- **First sign-in:**
  - generate the identity and create the bundle;
  - set up slots:
    - **passkey PRF**, when available: if `create()` returns no PRF result, call `get()`; pass the PRF output to the worker immediately;
    - **device**, always offered: a non-extractable AES-GCM key stored in IndexedDB;
    - **recovery code**: 24 words, shown once and confirmed by re-entering 3 random words. Mandatory when the only other slot is a device key.
  - call `navigator.storage.persist()`;
  - upload with `PUT /v1/me/keys`.
- **Unlock** at app start:
  - use the device slot automatically if present;
  - otherwise prompt for a passkey;
  - otherwise ask for the recovery code;
  - afterwards, offer to trust this device.
- **Lock:** manual lock and sign-out wipe the keys from the worker. An "untrusted device" mode keeps no device slot.
- **Security settings page:** list slots, add a passkey slot, regenerate the recovery code (re-wrap), remove this device. Show the user's own safety-code material (used by WP-14).

## Out of scope

Project keys (WP-14 onward) and data decryption (WP-19).

## Design notes

- No new crypto here. All formats come from `packages/crypto` (WP-03).
- PRF outputs and recovery words cross the main thread once. Drop references right after transfer.
- The device `CryptoKey` is stored in IndexedDB by structured clone and stays non-extractable.

## Acceptance

- Unit tests for the worker RPC.
- Playwright tests:
  - first-run setup with a PRF virtual authenticator (`hasPrf: true`);
  - a reload auto-unlocks via the device slot;
  - a fresh browser context unlocks with the recovery code;
  - a wrong recovery code is rejected;
  - after Lock, a key operation fails.
- `make check` is green.

## Handoff notes

**What exists** (`apps/web/src/`)

- **`crypto/rpc.ts`:** the typed RPC. `expose(handlers, endpoint, ready?)` in the worker, `wrap<H>(endpoint)` on the page (a `Remote<H>`: same functions, async); `transfer(value, [buffers])` moves buffers instead of copying; errors cross as `RpcError` with the thrower's `code` (YGG1 codes, `locked`, …; `internal` otherwise). A worker that fails to load rejects pending calls (`worker-failed`).
- **`crypto/service.ts`:** `createKeyService()`, the worker's functions. Its closure holds the unlocked identity and bundle key, a handed-over PRF output and a setup draft; nothing secret is returned. Functions: `status`, `deviceSlot`, `stashPasskeyOutput`, `stashedPasskey`, `startSetup`, `finishSetup`, `unlock(bundle, {kind: "device" | "passkey" | "recovery"})`, `trustDevice`, `addPasskey`, `newRecoveryCode`, `forgetDevice`, `lock` (zeroes keys). Slot changes take the latest `StoredBundle` and return the next one; `requireUnlocked(bundle)` also checks the bundle is this identity's and still opens under the bundle key. **Later WPs add their key operations here, behind `requireUnlocked()`.**
- **`crypto/worker.ts`:** the worker entry (`expose(createKeyService(), self, ready())`). **`crypto/deviceKeys.ts`:** the IndexedDB database `ygg-keys`, store `device-keys` (`{userId, slotId, key}`), opened only in the worker.
- **`crypto/keys.ts`** (page side): `keyWorker()` (one worker per tab, started on first use), `keysQuery(userId)` (`/v1/me/keys` as a `StoredBundle`, `null` before setup), `keyStatusQuery`, `saveBundle`, `latestBundle`, `trustThisDevice`, `withoutSlots`, `persistStorage`, `fingerprint`, `slotCreatedAt`, base64 helpers, and locking: `lockKeys(queryClient, "manual" | "sign-out")` broadcasts on the `BroadcastChannel` `ygg-keys`; `followLocks` (mounted in `App.tsx`) locks the other tabs; `mayAutoUnlock()` is false after a manual lock until reload.
- **`crypto/passkeys.ts`** (page side): `prfExtension` (`prf.eval.first = PRF_INPUT`), `takePrfOutput` (keeps only `prf.enabled` for the server), `handOverPrfOutput` (transfers the buffer to the worker), `evaluatePasskey(credentialIds)` (local `get()`, no server round trip), `registerPasskey(name, {unlock})` (PRF from `create()`, else a following `get()`), `wipe`.
- **`auth/session.ts`:** `signInWithPasskey` evaluates PRF in the sign-in ceremony and hands the output to the worker after the server accepts it, so a passkey sign-in unlocks without a second prompt; `signOut` locks first.
- **`keys/`:** `KeyGate` (route component), `KeySetup` (passkey, "Trust this device" on by default, recovery code; skip only when a passkey slot exists), `Unlock` (auto: device key, then a passkey output from sign-in; otherwise buttons for device and passkey plus the recovery-code field; afterwards "Trust this device?"), `RecoveryCode` (24 words shown once, then 3 random words to re-enter).
- **Routes:** the pathless `keys` route under `app` renders `KeyGate`; `/` and the new `/security` sit under it. `/devices` and `/passkeys` stay outside, so account pages work without keys. **WP-14: put project routes under `keysRoute`.**
- **`pages/Security.tsx`:** identity fingerprint (SHA-256 of `x25519 ‖ ed25519`, as `/v1/users/{id}/public-keys` reports it), slot list (passkey names matched by credential ID, "This device", added date from the UUIDv7), remove a slot (never the last), add a passkey, trust or remove this device, new recovery code (stored only after confirmation). The account menu gained **Security** and **Lock**.
- **Passkeys page:** deleting a passkey also removes its `passkey-prf` slot unless it is the last slot.
- **API:** `PasskeyCredential.credentialId` (standard base64) so the web app can match slots to passkeys.
- **`packages/crypto`** is `"sideEffects": false`, so the page bundle takes only `PRF_INPUT`; libsodium, HPKE and BIP39 stay in the worker chunk.

**Tests**

- Vitest `src/crypto/service.test.ts` (node environment, `fake-indexeddb`): 4 RPC tests (results and error codes, unknown and inherited methods, transfer detaches, concurrent calls) and 10 service tests over a `MessageChannel` (setup with all slot kinds, recovery mandatory without a passkey, device unlock in a fresh worker, recovery with odd case and spacing, wrong and invalid codes, passkey output used once and only for its slot, lock refuses key operations, another identity's bundle refused, replacing recovery/passkey/device slots, forgetting the device).
- Playwright `e2e/keys.spec.ts`: setup with a PRF virtual authenticator then reload auto-unlocks via the device slot; a fresh context unlocks with the recovery code after a wrong and an invalid one, and stays untrusted; after Lock a key operation in the page's worker answers `locked` until "Unlock with this device"; a passkey sign-in unlocks an untrusted browser, and so does "Unlock with passkey". `a11y.spec.ts` adds setup (both steps), recovery confirmation, security and unlock pages.
- Existing specs now expect "Set up your keys" after a first sign-in; `helpers.ts` gained `setUpKeys(page, {passkey, trustDevice})` (returns the recovery code) and `accountMenu(page, email, item)`.

**Verification:** `make check` green (web Vitest 20, API 503). `CI=1 playwright test --repeat-each 3 --retries 0`: 45/45. axe: zero violations on the new pages in both themes. `make gen`: no drift.

**Decisions and deviations**

- **Own RPC instead of Comlink:** ~100 lines, typed end to end, and it keeps error codes, which Comlink's default error serialisation drops.
- **The page fetches and stores bundles;** the worker never calls the API (the refresh logic needs Web Locks and localStorage on the page). Bundles are ciphertext, so this exposes nothing.
- **Setup always generates the recovery code,** and the worker refuses to finish without it unless a passkey slot exists. A failed `PUT` keeps the created bundle in memory, so "Try again" stores the same identity.
- **Manual lock on a trusted device** only clears memory; the device key would undo it at once, so auto-unlock waits until reload. Recorded as an honest limit in `docs/architecture.md` §16, with the worker and device-key decisions in §4.7.
- **"Untrusted device" mode** is "Trust this device" left off at setup, or "Not now" after unlocking: no device slot, nothing stored.

**Follow-ups**

- **WP-14:** read the user's own public keys from `keyStatusQuery` (or `fingerprint()` for display); add the epoch-key operations (open wraps, wrap to members, verify the log) to `service.ts`; cache `LogState` encrypted (device key or derived key, never plaintext IndexedDB).
- **WP-19:** decryption functions go into `service.ts`; return only the requested plaintext (transfer its buffer).
- **WP-32:** after an identity reset the user sees setup again; this browser's old device key is replaced at setup (records are per account).
- `PUT /v1/me/keys` replaces all slots without a version check, so two tabs changing slots at the same moment can lose one change. Every change starts from `latestBundle()`, which keeps the window small; add an `If-Match` on `keyGeneration`/`updatedAt` if it matters.
- Registering a passkey on the Passkeys page does not add a key slot; the Security page's "Add a passkey" does.

**Gotchas**

- **Chrome throws on `fill()` of a detached buffer** (Node does not): after `transfer`, wipe with `wipe()` (checks `byteLength`).
- **`allTextContents()` does not wait;** assert the count first.
- **Cancelled animations reject `finished`;** the axe helper now ignores that.
- **The E2E key-operation probe** imports `/src/crypto/keys.ts` in the page: the Vite dev server serves the module the app already loaded, so it reaches the same worker.
- **`self` in the worker** is typed through the RPC `Endpoint` interface; adding `/// <reference lib="webworker" />` clashes with the DOM lib.
