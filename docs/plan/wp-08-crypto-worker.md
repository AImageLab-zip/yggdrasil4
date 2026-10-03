# WP-08 · Crypto worker and key unlock

- **Status:** todo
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

_To be written by the session that executes this WP._
