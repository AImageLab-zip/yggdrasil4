# WP-53 · Known bugs: passkey slots, create-only secrets, E2E flake and database

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (2. Autosave and known bugs)
- **Depends on:** after WP-50
- **Spec:** §8 (passkeys as unlock methods), §7 (UID mapping secret); `docs/architecture.md` §3, §4.7, §13

## Goal

Fix four bugs left by Phase 1 that cost data, keys or CI time.

## Inputs from earlier WPs

- **Passkey page adds no key slot** (WP-08): registering a passkey on the Passkeys page (`apps/web/src/pages/Passkeys.tsx`) creates a sign-in credential only; only Security → "Add a passkey" also adds a `passkey-prf` key slot. A user who registers there believes the passkey unlocks their keys. Deleting a passkey there already removes its slot (`Passkeys.tsx:94-101`).
- **`deid-uid` is last-writer-wins** (WP-21): `PUT …/secrets/{name}` replaces, so two admins creating the `deid-uid` secret at once (the admin publishing, or an admin's first upload for an older project, `apps/web/src/projects/deidSecret.ts`) keep the last one; UIDs and date shifts derived from the lost secret no longer match the project's.
- **Flaky `apps/web/e2e/upload.spec.ts` network assertion** (WP-25): it searches PUT bodies (tens of MiB of random ciphertext) for 4–6-byte markers such as `MRN-` and `E2E-00`, which turn up by chance.
- **E2E database accumulation** (WP-34): the local `ygg_e2e` database keeps every run's projects; after many runs the console table slows and toast checks get flaky.

## Scope

- **Passkeys page:** registering a passkey there also adds its key slot when the keys are unlocked (asking for the PRF in the same ceremony), or, when the authenticator has no PRF, says that this passkey signs in but does not unlock the keys. Share the code path with Security → "Add a passkey".
- **Create-only secrets:** a create-only variant (`POST …/secrets` or `If-None-Match: *`) that answers 409 when the secret exists; the client then reads the existing secret and uses it. Keep `PUT` for deliberate rotation by admins, if anything uses it.
- **Upload spec:** check markers only in plaintext request bodies (JSON) and in the request URLs, not in object uploads, or use long random markers; keep the intent (no real ID or pseudonym leaves in plaintext).
- **E2E database:** `make e2e` starts from a clean `ygg_e2e` (drop and migrate, then seed) unless `YGG_E2E_KEEP=1`; document it in `CLAUDE.md`'s command list.

## Out of scope

Key slot design changes (WP-43).

## Acceptance

- E2E (`passkeys.spec.ts`, virtual authenticator with PRF): a passkey registered on the Passkeys page unlocks the keys after a Lock; with a non-PRF authenticator the page says it does not.
- API test: two concurrent create-only requests for `deid-uid` give one 201 and one 409, and the stored secret is the first; web test: the client that gets 409 uses the stored secret.
- `upload.spec.ts` passes 20 runs in a row (`--repeat-each 20`) and still fails if a pseudonym is sent in a JSON body (show it once).
- Two consecutive `make e2e` runs start with the same number of projects in `ygg_e2e`.
- `make check` is green.

## Handoff notes

*Written by the session that executes this WP.*
