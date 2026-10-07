# WP-53 · Known bugs: passkey slots, create-only secrets, E2E flake and database

- **Status:** done-with-followups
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

**What exists**

- **Passkeys page adds the key slot** (`apps/web/src/crypto/passkeys.ts` `addPasskey(queryClient, userId, name)` → `{ passkey, added }`, `PasskeyAdded = "unlocks" | "no-prf" | "locked" | "sign-in"`). It asks the worker for the key status and reads the bundle (a superadmin's passkey-less session cannot: treated as no bundle); with the keys unlocked it registers with the PRF evaluation (`registerPasskey(name, { unlock: true })`) and adds the `passkey-prf` slot (`keyWorker().addPasskey` + signed `saveBundle`). Both `pages/Passkeys.tsx` and Security → "Add a passkey" (`pages/Security.tsx`) use it. The Passkeys page toasts the outcome: "Passkey added. It signs in and unlocks your keys." (ok), or a warning that it signs in but does not unlock (no PRF, or keys locked); before setup or for a superadmin's first passkey the old "Passkey added". With a bundle and the tab locked, the page says so above the form (`data-guide="passkeys-locked"`) with a link to `/security` (whose KeyGate shows the unlock screen).
- **Create-only secrets:** `POST /v1/projects/{project_id}/secrets/{name}` (`projects_create_secret`, `manifest.edit`, project row locked): 201, or 409 `secret-exists`; audited as `secret.update` like `PUT`. `PUT` stays for deliberate rotation (only `scripts/seed.ts` and `e2e/fresh.ts` use it, after checking that none exists). `apps/web/src/projects/deidSecret.ts` `ensureDeidSecret` POSTs and on 409 re-reads (`deidSecret(…, { fresh: true })`) and returns the stored secret, zeroing its own. Arch §3 (UID bullet) records it.
- **Upload spec:** URLs and API bodies are checked for every marker; object uploads (storage PUTs: `/a/` outside `/v1/`) only for markers of 8 bytes or more (`PLAINTEXT-MARKER`, which is the payload pattern, `YGG-STUB`, `Chest CT`). JSON bodies carry binary as standard base64, which has no `-`, so `MRN-` and `E2E-00` cannot appear there by chance.
- **Clean E2E database:** `apps/web/e2e/api.sh` drops `ygg_e2e` (`WITH (FORCE)`) and recreates and migrates it on every run, unless `YGG_E2E_KEEP=1`; the `seed` project then seeds it (fresh recovery codes in `.seed/e2e`). With a reused API (`reuseExistingServer` locally), `api.sh` does not run and nothing is dropped. CLAUDE.md and the Makefile help say so.
- **`requests.spec.ts` "fetch failed" flake:** the E2E API now runs uvicorn with `--timeout-keep-alive 30`. Diagnosis (not reproduced on demand): Node's fetch keeps idle sockets 4 s with a timer that ticks once a second, uvicorn closed them at 5 s, so a test's Node API client (`session.api.GET("/v1/me")` after a long browser step) could reuse a socket the server was closing.

**Verification** (this session)

- `make check`: green (pytest 1079 passed, 6 skipped; web 372, the other suites green).
- API: `test_data.py::test_concurrent_secret_creations_keep_the_first` (two admins' concurrent POSTs: one 201, one 409 `secret-exists`, the stored value is the 201's; a later POST does not replace it; stale epoch 409; viewer 403), run three times; `test_authz_sweep.py` with the new gate. Web: `projects/deidSecret.test.ts` (creates; on 409 returns the stored secret, not its own; reads an existing one without creating).
- E2E `passkeys.spec.ts` (7 passed): a PRF passkey added on the Passkeys page shows in Security's slots and unlocks after a Lock (no device key); a non-PRF authenticator (`addVirtualAuthenticator(page, { prf: false })`) gets the "does not unlock … no PRF support" warning and no slot; with the tab locked the page shows the notice and the "they were locked" warning. (Not run against the old code.)
- `upload.spec.ts --repeat-each 20`: 41 passed (both tests × 20, plus seed). Shown once: with a `fetch` POST of `{"pseudonym":"E2E-001"}` added before the checks, the test failed with `E2E-00 in http://localhost:5180/v1/projects` (the change was then removed).
- Two consecutive `make e2e` runs: **106 passed, 2 skipped** each (requests.spec.ts included); a poller on `ygg_e2e` saw 42 projects before the first run, then 0 → 1 after seeding → 39 at the end, and again 0 → 1 → 39 for the second.

**Deviations**

- The create-only variant is `POST …/secrets/{name}` (the name stays in the path, like `PUT`), not `POST …/secrets` or `If-None-Match`.
- The passkey slot is added only when the keys are unlocked in that tab; the Passkeys page sits outside `KeyGate` (superadmins and accounts before setup use it), so a page load there starts locked even on a trusted device. The page says so and links to the unlock screen rather than unlocking itself.
- Added the keep-alive fix for the `requests.spec.ts` flake the caller named; it is a diagnosis from the error, not a reproduced failure.

**Follow-ups**

- A passkey registered while locked (or before WP-53) still has no slot; turning an existing PRF passkey into a key slot needs a local ceremony with it (`evaluatePasskey([id])` + `addPasskey`), which no page offers yet (WP-74, keys UX, could: "Use to unlock" on the Passkeys list).
- The "Can unlock keys" badge on the Passkeys list means "the authenticator has PRF", not "has a key slot".

**Gotchas**

- `make e2e` now wipes `ygg_e2e` each run; set `YGG_E2E_KEEP=1` to inspect data from a previous run or when running single specs repeatedly against a reused server.
- In Security.tsx the shared function is imported as `registerPasskey` (the mutation is already named `addPasskey`).
