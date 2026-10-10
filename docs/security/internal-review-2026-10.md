# Yggdrasil 4: internal security review before G2

This is the internal review run before the package goes to the external reviewers. It is part of the G2 package ([README.md](README.md)): the external reviewers see what we found ourselves and how each finding was handled.

- **Revision:** `main` @ `a308485` (wp-37).
- **Date:** 6 October 2026.
- **Resolution:** every finding's resolution (the work package, and the test that proves the fix or the limit that documents it) is in the table at the end, added in WP-50.
- **Mode:** read-only. No repository file was changed. Findings were confirmed with throwaway probes run against the dev compose services (Postgres, Garage, Mailpit) and the real code; the probes were not committed. Each Phase 1b work package that fixes a finding turns its probe into a regression test (`docs/plan/README.md`, Phase 1b).
- **Passes:** five reviewers (sign-in and sessions, cryptography, authorization, input handling, web), then a consolidation that re-ran the key probes. "The input reviewer" is the input-handling pass.
- **Paths:** `apps/api/src/ygg_api/` is abbreviated when a path starts with a module of the API (`data/assets.py`, `auth/otp.py`, …).
- **Known limits:** documented limits (threat-model §5) are not reported again, unless the documentation understates them.

**Count by severity:**

| Severity | Findings |
| --- | --- |
| Critical | 0 |
| High | 2 |
| Medium | 10 |
| Low | 23 |
| Info | 4 |

"Verified" means confirmed by running something, unless the finding says "read only". Unconfirmed items are listed separately at the end.

---

## HIGH

### H1. Stored XSS on the S3 host (same-site with the app): passkey PRF harvest and cookie tossing

**Where:**
- `apps/api/src/ygg_api/storage.py:98-113`: presigned PUT and part URLs sign only `host`. No `ContentType` is signed, and GETs set no `ResponseContentType` or `ResponseContentDisposition`.
- `data/assets.py:272-278`: completion checks only the size.
- `deploy/caddy/Caddyfile:77-85`: the `{$YGG_S3_URL}` site adds HSTS and nosniff only. There is no CSP sandbox, no Content-Disposition and no Content-Type override.
- `deploy/.env.example:8-11` and `apps/landing/.../install.mdx` recommend `YGG_WEBAUTHN_RP_ID=ygg.example.org` with `YGG_S3_URL=https://s3.ygg.example.org`. The S3 host is therefore a subdomain of the RP ID.

**Scenario:**
1. Any member with `data.upload` (or `annotations.write`, for derived assets) creates a slot and PUTs an HTML payload with `Content-Type: text/html`.
2. They complete the upload, mint a presigned GET (300 s, or one fresh per click through a redirector), and send it to a colleague.
3. The page runs as `https://s3.ygg.example.org`. From there it can:
   - **Harvest the PRF output.** It calls `navigator.credentials.get({rpId:"ygg.example.org", extensions:{prf:{eval:{first:"YGG1 passkey-prf"}}}})`. The prompt shows the genuine site. The PRF output P depends only on the credential and the input, so P is exactly the secret of the victim's `passkey-prf` slot (YGG1 §11.3). Combined with the slot ciphertext, P yields the identity private keys and every project key the victim holds. The attacker can get the slot ciphertext by phishing an OTP on the official subdomain and then calling `GET /v1/me/keys`, or from any later DB or backup leak.
   - **Toss cookies.** It sets `ygg_access` and `ygg_refresh` with `Domain=ygg.example.org`. The cookies have no `__Host-` prefix, and Starlette keeps the last duplicate. That allows a session swap or login CSRF, or a cookie-bomb denial of service.

**Verification:**
- A probe re-run during consolidation against dev Garage with the real `Storage` presign code: `PUT 200`, then `GET 200 text/html None`. The uploader's Content-Type was served back, with no Content-Disposition.
- A `curl` probe against the real production Caddy image and Caddyfile: the S3 vhost returns only HSTS, nosniff and the upstream Content-Type.
- Starlette's duplicate-cookie handling: `cookie_parser` keeps the last value.
- The WebAuthn rpId-suffix rule, the PRF determinism and the cookie coexistence follow from the WebAuthn spec and RFC 6265bis. They were not run in a browser.
- Not run end to end through a full production compose stack.

**Fix:**
- On the S3 site in Caddy:
  - add `Content-Security-Policy: default-src 'none'; sandbox` (an opaque origin gets no cookies and no WebAuthn);
  - add `Content-Disposition: attachment` and `X-Frame-Options: DENY`;
  - override `Content-Type: application/octet-stream`.
- Sign `ContentType=application/octet-stream` into PUTs, and set response overrides on GETs.
- Document that the S3 host must not be a subdomain of the RP ID (ideally it should be a different registrable domain).
- Use `__Host-` cookies, or reject requests that carry duplicate session cookies.

### H2. A processor's first contact is unverifiable: a server can pin it to a forged log and read every output

**Where:**
- `sdk/python-processor/src/yggdrasil_processor/trust.py:109-113`: with no pin, it replays without a root.
- `runner.py:621-628`: the pin is saved after `check_context`.
- `runner.py:271-278`: grants are opened with the processor's own X25519 key, independently of any log.
- `apps/web/src/crypto/processors.ts` (`grantKeys`): grant `info` does not bind the project or the log.

**Scenario:**
- When a newly registered processor first syncs, a malicious operator serves it a forged log. The genesis and admin are the server's own; the `processor` record carries the processor's public keys, entry ID, descriptor hash and access (all known to the server); the epoch key is the server's.
- `check_context` passes. The real members' per-job grants still open.
- The processor seals every output key and log line to the forged `pk_e`. The server opens them, then re-seals each key to the real `pk_e`. HPKE base mode lets anyone seal to a public key, so members see valid outputs and nothing is ever detected.
- The processor pins the forged root permanently.
- Unlike a member, a processor has no safety-code or out-of-band check at all. The Docker template's `VOLUME /state` together with `--rm` and no `-v` loses the pin on every restart, which reopens the window.
- Threat-model limit 3 covers members and admins only.

**Verification:** A probe built on the SDK's real code and its test `FakeApi` (a forged log served at first contact): "forged log accepted; root … != real root", "real grant opens under forged context: True", "server recovers output key: True", "members open the re-sealed key: True".

**Fix:**
- Require an out-of-band trust anchor at processor setup: the project root hash, or an admin's Ed25519 key, shown in the registration dialog and passed as `--root` / `YGG_PROCESSOR_ROOT`. Refuse to run without it, or at least without an explicit `--tofu`.
- Bind grants to the project (or root) in `info`.
- Document the limit for processors.

---

## MEDIUM

### M1. Any OTP-only session can replace the account's key bundle and every slot; the victim's browser then deletes its own device key

**Where:**
- `apps/api/src/ygg_api/auth/keys.py:127-170` (`put_keys`): `previous` is optional, there is no proof of key possession, and `CurrentAuth` accepts OTP sessions of non-superadmins.
- `apps/web/src/crypto/service.ts` `open()` (device branch): `deleteDeviceKey` runs on any `Ygg1Error`.

**Scenario:**
1. A mailbox thief (or anyone holding a session cookie) signs in by email code.
2. They PUT the same public keys with a random bundle and random slots.
3. The passkey, recovery and device slots are all gone server-side. On its next start, the victim's trusted browser fails to unlock and deletes its device key.
4. The identity is lost for good. Recovery needs a superadmin reset plus an admin re-share; if every admin is targeted, the project can no longer be administered.

The threat model says the mailbox "gives an empty account".

**Verification:** An API test against the real API (a second OTP-only session of the same email): the thief's PUT returned 200, and the bundle and every slot were replaced.

**Fix:**
- Require a signature by the stored Ed25519 identity over the new bundle and slots (or a fresh passkey session) for `PUT /v1/me/keys` once the identity exists.
- Make `previous` mandatory.
- Keep the previous bundle for rollback.
- Do not auto-delete device keys; ask the user instead.

### M2. Ciphertexts are not bound to their context, so the operator can forge, move or roll back data

**Where:**
- `apps/web/src/crypto/service.ts:465-477` (`objectKey`) and `data.ts` `openRows`/`openPayloads` accept `keyMode: "sealed"` and the sealed key from any server row, for any kind.
- The small-object AAD (YGG1 §4) binds only type, ID and revision. `entity-meta-v1` and `annotation/payload-v1` carry no parent, target, task, author or version.

**Scenario:** a malicious operator can:
- **Forge content.** Seal a random key to the public `pk_e` (HPKE base mode) and inject or replace patients, studies, series, assets, annotation bodies, "processor proposals" and job log lines. All of them authenticate as genuine.
- **Re-parent rows.** Move a series or study to another patient, or re-target an annotation: the hierarchy is plaintext and unbound.
- **Roll back.** Replay an older `enc_meta` of the same row and epoch (revision 0).

None of this is in the threat model's adversary goals or limits. The spec §6 note on optional author signatures is not implemented.

**Verification:** the existing test `apps/web/src/crypto/data.test.ts:62-109`, which passed when run, seals a `patient` row using only `project.epoch.publicKey`, and `openRows` returns it as valid. The rest was read only.

**Fix:**
- Refuse `sealed` for member-written kinds (patient, study, series, source assets, member annotations).
- Authenticate processor-written objects to a processor of the verified log: HPKE `mode_auth` with its X25519 key, or an Ed25519 signature over (objectId, revision, ciphertext hash).
- Bind the parent or target, and a version counter, into `enc_meta` and payloads (or their AAD).
- Document what integrity the server can and cannot violate.

### M3. Per-job grants are chosen from server-supplied plaintext hierarchy, so per-job access is effectively full-project against a colluding operator

**Where:**
- `apps/web/src/processors/inputs.ts:84-197` (`jobInputs` filters on server-returned `patientId`, `studyId` and `seriesId`).
- `service.ts:1252` (`grantKeys` derives a key for any ID it is given).

**Scenario:** an operator who also runs, or colludes with, a per-job processor registered by an admin (for example a hosted reference processor) lists arbitrary object IDs as children of the job's target. This works across sites too, because site scoping is server-only. The triggering member's worker derives and grants those keys to the processor.

**Verification:** read only. This is the same root cause as M2: the parent is unbound.

**Fix:**
- Bind parents into the encrypted metadata and check them before granting; or
- show the member the grant count and scope; or
- document that per-job access does not hold against an operator who controls the processor.

### M4. De-identification: D, X/D and X/Z/D on sequences recurse instead of replacing, so identifying content in ContentSequence, institution and operator sequences survives

**Where:** `packages/deid/src/dicom.ts:382-383` (`case "D": if SQ → sequence(...)`). `actionFor` maps composite codes to D.

**Scenario:** these values survive Basic Profile de-identification:
- the TextValue and code meanings inside ContentSequence;
- InstitutionCodeSequence code meanings (while InstitutionName becomes "ANONYMIZED");
- OperatorIdentificationSequence and PersonIdentificationCodeSequence values;
- GraphicAnnotation, WaveformAnnotation and VerifyingObserver contents.

PS3.15 applies these actions "to the Sequence and all of its contents". Ingest filters only on the Modality value, so SR-like content in accepted modalities passes. The leak is to project members and processors (the data is still encrypted against the operator).

**Verification:** A probe through `deidentifyPart10`, re-run during consolidation: `ContentSequence TextValue: survived=["Rossi","Mario",…]`, `InstitutionCodeSequence: survived=["Policlinico"]`, `OperatorIdentificationSequence: survived=["OPERATOR_BIANCHI","EMP-777"]`.

**Fix:**
- D on an SQ: replace with a single dummy item, or empty it.
- Composite actions on an SQ: X (or Z, empty).
- Recurse only for K, C and U.
- Add conformance tests.

### M5. De-identification keeps attributes Table E.1-1 does not list, including identifiers, and keeps UN or unknown elements raw

**Where:** `packages/deid/src/dicom.ts:335-347`: no rule means the element is kept; UN elements are kept as raw bytes.

**Scenario:** these survive:
- PatientBirthDateInAlternativeCalendar (0010,0033) and PatientDeathDateInAlternativeCalendar (0010,0034);
- DocumentAuthorTrial (PN);
- RequestingPhysicianIdentificationSequence;
- Overlay Label and Description (60xx,1500/0022);
- other PN, DA and free-text attributes;
- an unknown standard tag encoded as UN that holds an item with PatientName;
- group-0002 elements placed after the meta group in the data set (SourceApplicationEntityTitle, PrivateInformation).

**Verification:**
- Probes through `deidentifyPart10` and `readPart10`: "Overlay label/description: survived", "Unknown std tag as UN: survived=["Rossi","Mario",…]".
- The alternative-calendar dates and DocumentAuthorTrial were reported as surviving by the input reviewer.

**Fix:**
- Remove unlisted PN, DA and DT attributes and free-text VRs; better, use an allowlist of the attributes the IODs need.
- Drop UN elements that have no rule, and any 0000, 0002 or 0004 group element found in the data set.
- Add the alternative-calendar dates and retired PN attributes as supplementary rules.

### M6. Presigned PUTs bind neither size nor checksum: quota bypass and replacement of completed assets

**Where:** `storage.py:98-113`, `data/assets.py:222-236, 246-279, 372-403` and `processors/outputs.py:436-457`.

**Scenario:**
- **Quota bypass.** A member, an annotator (derived role) or a processor token declares 54 bytes, then PUTs 48 MiB. A 16 MiB part URL also accepts 40 MiB. The asset stays pending and is never swept, so the quota counts only the declared size.
- **Replacement after completion.** After `/complete`, the still-valid PUT URL (900 s) replaces the completed object with different bytes. The row keeps the old size and SHA-256, and the web client never checks the SHA-256 on download.
- Any member can produce valid ciphertext for a member-written asset (limit 7), so the replacement can be silent.

**Verification:** run against the real Garage, by two reviewers independently:
- an API test (`test_p3`): a PUT after completion stored 5242880 bytes against a row of 153;
- input reviewer: 54 bytes declared and 48 MiB stored;
- the fix was checked too: signing `ContentLength` and `ChecksumSHA256` makes Garage answer 403 or 400.

**Fix:**
- Sign `ContentLength`, and `ChecksumSHA256` for single PUTs (per-part checksums for multipart); add `x-amz-checksum-sha256` to the CORS allowed headers.
- Verify the checksum at completion.
- Sweep stale pending assets.
- Have clients check the stored SHA-256.

### M7. Any annotator can delete another member's or a processor's derived asset, even one an accepted annotation references

**Where:** `apps/api/src/ygg_api/data/assets.py:297-306` (`_writing`) and `503-522` (`delete_asset`): `annotations.write` plus site scope is enough. There is no authorship check and no reference check. `instance/retention.py:64-73` ignores `revisions.assets`.

**Scenario:**
- Annotator B deletes A's labelmap behind an accepted annotation.
- The object is purged within about 16 minutes, and the accepted annotation points at nothing.
- The same works against a processor's outputs.

**Verification:** An API test on the real stack (`test_p1`). The author's DELETE of the accepted annotation returned 409; the other annotator's DELETE of the asset returned 204; the annotation is still accepted; the download returns 422.

**Fix:**
- Refuse to delete a derived asset that any live revision references.
- Otherwise restrict deletion to the referencing annotation's author or an admin.
- Make retention skip referenced assets.

### M8. Opening JPEG-Baseline colour DICOM puts decrypted pixels into a Blob and a `data:` URL

**Where:** `@cornerstonejs/dicom-image-loader@5.11.4`, `decodeImageFrame.js:39-43` → `decodeJPEGBaseline8BitColor.js:20-56` (`new Blob([pixelData])`, then `img.src = "data:image/jpeg;base64,…"`). It is reached from `packages/cornerstone/src/loader.ts:117` on the main thread.

**Scenario:** any 8-bit RGB or YBR JPEG-Baseline instance (common for IO, PX and colour secondary captures) puts plaintext image data into a Blob, which Chrome may page to `blob_storage` on disk, and into the image cache. This breaks arch §4.7. The CSP allows it (`img-src data:`).

**Verification:** A Node probe of the installed `decodeJPEGBaseline8BitColor.js` with `Blob` and `Image` instrumented: "img.src scheme: data:image/jpeg;base64," and "Blobs created: [{type:image/jpeg}]". The code path was re-read during consolidation.

**Fix:**
- Route transfer syntax .4.50 colour frames to the worker codec (libjpeg-turbo), or patch that branch out.
- Drop `data:` from `img-src` so any regression fails loudly.

### M9. OTP brute force: about 25 guesses per hour per account indefinitely; the per-IP limit uses the full IPv6 address

**Where:** `auth/otp.py:161-164, 203-231` (attempts are counted per challenge only); `settings.py:127-140`; `auth/sessions.py:73-74`.

**Scenario:** 5 codes per hour × 5 attempts gives about 219,000 guesses a year, roughly a 20% chance a year against one passkey-less account. The attack is parallelisable across accounts. Rotating addresses within an IPv6 /64 bypasses the per-IP limit.

**Verification:**
- The arithmetic and the limits were read.
- The concurrency path was confirmed sound: 14 concurrent wrong guesses gave exactly 5 attempts, and a double use gave a single 200.

**Fix:**
- Cap failed verifications per email across codes (daily cap or backoff).
- Key IPv6 limits on the /64.
- Use longer codes.

### M10. The project audit chain gives site-scoped members other sites' encrypted review reasons

**Where:** `apps/api/src/ygg_api/projects/routes.py:314-322` (not site-filtered) and `audit.py:293` (returns `reason`).

**Scenario:**
- A member scoped to site 1 gets 404 for a site-0 annotation.
- The same member reads the reviewer's `audit-reason` ciphertext from `GET …/audit` and decrypts it with the project key.
- They also see site-0 object IDs and activity.

Site scoping is the only barrier there is (limit 6).

**Verification:** An API test on the real stack (`test_p2`).

**Fix:** omit `reason` (or the whole event) for objects outside the caller's scope. Store `site_id` on audit events.

---

## LOW

**L1. A same-origin script can recover the identity keys on a trusted device.** The worker boundary does not hold there.
- **Where:** `apps/web/src/crypto/deviceKeys.ts:9`. "Only the worker opens it" is a convention: IndexedDB is per origin.
- **Scenario:** any page script (XSS, a malicious dependency, or H1 if it ever ran on the app origin) can do this:
  1. Read the non-extractable CryptoKey from `ygg-keys`.
  2. Fetch `/v1/me/keys`.
  3. Use `subtle.decrypt` on the device slot to recover BK.
  4. Open the bundle with BK.

  That gives permanent offline theft of the identity, not just session-bound misuse. This answers reviewer question 9: threat-model §3 overstates the boundary.
- **Verification:** read only, plus platform semantics.
- **Fix:** document it. Optionally, bind the device slot to a passkey or user verification.

**L2. Third parties can lock passkey-less users out of OTP sign-in.**
- **Where:** `otp.py:164-177`. A new request voids the outstanding code, and the per-email limit counts anyone's requests.
- **Verification:** An API test (`test_lockout`): after the attacker's request, the victim's code gave 400 `otp-invalid`, and their next request gave 429.
- **Fix:** rate-limit per (email, IP), and keep a few live codes.

**L3. Residual free-text channels survive in NRRD, JPEG and PNG.**
- **Where:**
  - `packages/deid/src/nrrd.ts:179-192`: gzip, text, hex and bzip2 payloads are copied whole, so text appended after the data survives, with `changes=[]`.
  - `nrrd.ts:197`: field values are never validated (`units`, `space units`, …).
  - `jpeg.ts:64-65`: JPGn and reserved segments, and APP14 or APP2 bodies, are kept.
  - PNG: the iCCP name and data after the zlib stream are kept.
  - Clean Descriptors scrubs only exact words.
- **Verification:** Probes through `deidentifyNrrd`, `deidentifyJpeg`, `deidentifyPng` and the Clean Descriptors option.
- **Fix:**
  - Decompress, truncate and re-serialize NRRD payloads.
  - Re-serialize NRRD headers from parsed values.
  - Allowlist JPEG markers.
  - Rewrite the iCCP name.
  - Show the cleaned descriptions for review.

**L4. Decompression and allocation are unbounded (denial of service).**
- **Where:**
  - `packages/cornerstone/src/volumeFile.ts:404`: `readLabelmap` runs on the main thread, so one bomb crashes every reviewer's tab.
  - `packages/deid/src/bytes.ts:26-43`.
  - SDK `labelmap.py:258`, and `volumes.py:82,92,112-116`.
  - dcmjs allocates about 2 GB for a 300-byte DICOM.
  - SDK `read_labelmap` accepts inf or NaN header values.
- **Verification:**
  - A gzip bomb through `readLabelmap` and `deidentifyNifti`: 1 MB inflates to 1 GiB with a peak of 2.4 GB.
  - A crafted DICOM through `readPart10`: a 1.9 GB ArrayBuffer.
  - The SDK cases were confirmed under `ulimit -v`.
- **Fix:**
  - Cap inflation at the declared voxel size plus slack.
  - Parse in workers.
  - Check element lengths against the remaining buffer.
  - Use `zlib.decompressobj(max_length)`.
  - Check shapes before reading `dataobj`.
  - Reject non-finite header values with `math.isfinite`.

**L5. Another member can take over a pending upload.**
- **Where:** `assets.py:361-375` with `rows.py:128-146`. A same-site member re-requests a slot for someone else's pending asset, matching series, size, SHA-256 and role (all of which `GET /assets` returns), and gets fresh URLs.
- **Scenario:** their bytes are stored, and the audit records the original member as the actor.
- **Verification:** run by the input reviewer.
- **Fix:** record who created a pending asset and re-issue URLs only to them. The checksum binding in M6 also stops the content swap.

**L6. An aborted multipart upload leaves its asset stuck forever, still holding quota.**
- **Where:** `instance/purge.py:184-194` does not clear `upload_id`, and `assets.py:395-397` reuses it.
- **Verification:** run. Part PUTs got 404 NoSuchUpload, and completion gave 409 `upload-incomplete` permanently.
- **Fix:** clear `upload_id` when aborting, or re-create the upload on NoSuchUpload.

**L7. CSV formula injection in the local mapping file, which holds real patient IDs.**
- **Where:** `apps/web/src/upload/mapping.ts:94-100`. Cells starting with `= + - @` are not neutralised.
- **Scenario:** a DICOM PatientID such as `=HYPERLINK(...&A3&B3)` leaks other rows' real IDs when the site opens the file in Excel.
- **Verification:** A probe of `serializeMapping` with formula-like IDs.
- **Fix:** prefix `'` on such cells (strip it again on import) and warn.

**L8. SRI does not cover workers, their dynamic imports or the .wasm codecs, the crypto worker included.**
- **Where:** `apps/web/scripts/sri.ts`. threat-model §4 ("every script and module the page loads carries Subresource Integrity") is false for workers.
- **Verification:** built the app and inspected the output (`.csp-script-hashes`, `index.html`, the worker chunks).
- **Fix:** correct the documentation. Optionally, pre-fetch worker URLs with `integrity`, or rely on SHA256SUMS or a verifier and say so.

**L9. The recovery code survives "Lock" in the TanStack MutationCache.**
- **Where:** `keys/Unlock.tsx:131`, `pages/Security.tsx:145` and `KeySetup.tsx:83`. `crypto/keys.ts` `lockHere` removes only the `KEYED` queries.
- **Verification:** A probe of `@tanstack/query-core`: after `removeQueries` of the keyed queries, the mutation cache still holds the code as variables.
- **Fix:** clear the mutation cache in `lockHere`, and do not keep the code as mutation variables or data.

**L10. Replacing the recovery code does not rotate the bundle key.**
- **Where:** `apps/web/src/crypto/service.ts:811-817`. The UI promises "the old one stops working" (`i18n/en.json:1026, 1032`).
- **Scenario:** the old code still opens any retained copy of the old slot (a DB backup, or a malicious operator), and through it the same BK and the identity.
- **Verification:** read only.
- **Fix:** rotate BK and re-wrap the remaining slots, or reword the UI and document the limit.

**L11. Sessions survive an identity reset and a passkey removal.**
- **Where:** `auth/keys.py:94-130`, `instance/users.py:267-277` and `auth/passkeys.py:243-254`.
- **Scenario:** a thief's session outlives the reset meant to stop them, and the first `PUT /v1/me/keys` after a reset sets the identity.
- **Verification:** read only.
- **Fix:** revoke sessions on reset (and optionally on passkey deletion), or offer "sign out everywhere".

**L12. Session cookies have no `__Host-` prefix.**
- **Where:** `auth/sessions.py:34-37, 77-80`. This is what enables the cookie tossing in H1.
- **Fix:** use `__Host-` names with Path=/, or reject duplicate cookies.

**L13. The email validator is too lax.**
- **Where:** `auth/users.py:15-24` accepts `a(1)@x.org`, `"x"<a@evil.co>` and `a,b@x.org`.
- **Scenario:** variants of one mailbox bypass the per-email limits (mail-bombing through verify-email, and the per-email limit on project requests). Stored addresses can differ from the mailbox mail actually reaches.
- **Verification:** An API test (`test_variants`), plus a delivery to Mailpit.
- **Fix:** a strict dot-atom grammar, plus a `parseaddr` round-trip check.

**L14. Every client behind one NAT shares the per-IP limit; with Docker's userland proxy, all clients collapse to the bridge gateway.**
- **Where:** `deploy/compose.yml:68-71`.
- **Verification:** The `curl` probe on the real Caddy image: the upstream saw `X-Forwarded-For: 172.26.0.1`.
- **Fix:** document how to preserve client IPs (IPv6 on the network, or no userland proxy); key limits on (email, IP).

**L15. Account enumeration by timing on `POST /v1/auth/otp`.**
- **Where:** `otp.py:166-194`.
- **Verification:** An API timing test over 30 accounts: median 9.7 ms for existing accounts vs 6.3 ms for absent ones. This contradicts arch §6 ("identical responses").
- **Fix:** do equal work on both paths, or move the account lookup into the job.

**L16. CI and release supply chain.**
- **Where:**
  - Actions are pinned by tag, not SHA, including in `release.yml`'s publish job, which holds `contents:write`, `packages:write` and `id-token:write`.
  - The documented cosign check `--certificate-identity-regexp '^…/repo/'` accepts any workflow on any ref.
  - The gitleaks image is pinned by tag.
  - `ci-*.yml` and `dco.yml` have no top-level `permissions`.
- **Verification:** read only.
- **Fix:** pin actions by SHA, and pin the cosign identity to `release.yml@refs/tags/v*`.

**L17. Container hardening in `deploy/compose.yml`.**
- **Where:**
  - garage and postgres have no `cap_drop` or `read_only`.
  - caddy runs as uid 0 with a writable root.
  - Secrets are passed as plain env vars, visible in `docker inspect`.
  - The Garage admin port 3903 is on the proxy network (token-protected).
- **Verification:** read only.
- **Fix:** use `*_FILE` or secrets mounts, drop capabilities, and use read-only root filesystems.

**L18. A client's first contact with a project is visible to the server, and a trust entry that fails to open is silently treated as first contact.**
- **Where:**
  - `service.ts:320-321, 365`: first contact fetches `after=0`, so the server can target forged logs or substituted keys (limit 3) at exactly the clients that cannot detect them.
  - `crypto/trust.ts:82`: an unreadable trust entry clears the pin, and any alert with it, contrary to "never cleared silently".
- **Verification:** read only.
- **Fix:** document both. Distinguish "no entry" from "corrupt entry", and alert on the latter.

**L19. Removal protects new data only while the server is honest.**
- **Where:** the epoch check `projects/epochs.py:41-44` is server-only.
- **Scenario:** a malicious operator withholds the rotation from the other writers (limit 4). They keep encrypting under the old epoch, whose key the removed member holds. Together, limits 4 and 5 give a removed member, colluding with the operator, the project's new data. The threat model presents removal as protecting new data.
- **Verification:** read only.
- **Fix:** document this combination.

**L20. Unsalted `parametersHash` in plaintext revisions reveals low-entropy job parameters.**
- **Where:** `sdk/.../runner.py:315` (SHA-256 of the plaintext) is stored in `annotation_revisions.parameters_hash`.
- **Scenario:** the operator can brute-force the parameters, which spec §4 lists as encrypted.
- **Verification:** read only.
- **Fix:** use HMAC under the job parameters' key.

**L21. A tombstone's deletion time can predate the issue of an upload URL.**
- **Where:** `data/routes.py:203-208` and `annotations/service.py:464-481` use `func.now()`, the transaction start time.
- **Scenario:** a delete waiting on the project lock behind `request_slots` can leave an orphan object once the wait exceeds about 60 s.
- **Verification:** read only.
- **Fix:** take the time with `clock_timestamp()` after the lock.

**L22. Processor revocation cancels jobs without a `job.cancel` audit event per job.**
- **Where:** `processors/registration.py` `revoke()`.
- **Verification:** read only.

**L23. Every processor token, per-job ones included, receives every invitee's email through `GET /v1/processors/{id}/log`.**
- **Note:** this is by design per YGG1 §13, since invitation records carry `email`. Every member, viewers included, gets the same through `GET …/log`.
- **Verification:** read only.
- **Fix:** commit to a hash of the email, or document it.

## INFO

- **I1.** The dev server (`apps/web/vite.config.ts`) sends no CSP or framing headers, so CSP regressions show up only in `make smoke`. Production (`Caddyfile:43`) matches arch §17. Verified with `curl -sI`.
- **I2.** The manifest export Blob (`wizard/TemplateActions.tsx:50`) contains manifest text the project marked as encrypted. The arch §4.7 justification is inaccurate there.
- **I3.** The plaintext de-identification receipt carries `riskFlags` and `standard`, beyond spec §4's "profile, options, tool versions". The `photo` flag reveals the file format.
- **I4.** Dev only: uvicorn with its default proxy headers, behind the Vite proxy, lets local clients spoof `X-Forwarded-For`.

---

## Checked and found sound (abridged)

**YGG1 implementations, TypeScript and Python:**
- Chunk and small-object nonce and AAD construction, header checks and length checks.
- libsodium argument order.
- HPKE `info` and length checks.
- Chain walk with a published-key check at every step.
- Record codec canonicality; Python uses `fullmatch` throughout.
- Replay order: decode, place, signer, signature, rules.
- The `rejected` / `authentication-failed` distinction.
- Bundle open checks the public keys.
- Device-slot length checks.
- The 181 TypeScript crypto tests pass.

**Worker:**
- Writes always use the epoch of the verified log; an old wrap cannot downgrade the encryption epoch.
- Every processor key comes from the log.
- The worker never returns epoch, object or bundle keys.
- The RPC uses `Object.hasOwn`.
- BroadcastChannel messages can only lock.
- The PRF output is stripped from server requests.

**Server:**
- Every project route uses `allowed()` / `require()`, and `scoped()` / `in_scope()` on both project and site. No cross-project or cross-site IDOR was found.
- Grants must exactly match `inputs.collect`.
- Processor tokens are compared by SHA-256 and scoped to their processor and job.
- Crypto-shredding cascades every project table. The purge runs twice and aborts multipart uploads.
- OTP:
  - codes come from `secrets.randbelow`;
  - the HMAC is under a key derived from the pepper;
  - codes are compared with `compare_digest`;
  - `FOR UPDATE` prevents races past 5 attempts;
  - codes in the job queue are AES-GCM sealed.
- WebAuthn requires user verification. Challenges are single use, and `userHandle` is checked against the passkey owner.
- The Origin check fails closed.
- No GET mutates state.
- `/metrics`, `/docs` and `/openapi.json` are unreachable through Caddy (path tricks tested); the metrics token is compared in constant time.
- `init-env.sh` writes secrets with umask 077.

**De-identification and SDK:**
- NIfTI, PNG text chunks, JPEG APPn, COM and thumbnails, private tags, the preamble and file meta are handled.
- SDK input paths are UUID-validated, so there is no path traversal.

**Web:**
- No other HTML sinks; Driver.js text is escaped (`escapeHtml` is correct).
- No plaintext in localStorage, the Cache API, URLs or query persistence.

**Coverage gap:** `test_authz_sweep.py` is a gate-level sweep only. It uses random object IDs, the ACTIVE status only, and no site-scoped actor. M7 and M10 slipped through that gap.

## Unconfirmed, worth checking

1. A browser run of H1 in the documented `s3.<rp-id>` layout: does `credentials.get` with the parent rpId return PRF results, and does the script-set Domain cookie coexist with the host-only one? Also an end-to-end run through the production compose stack.
2. Processor registration signs `access` from the server's copy of the descriptor (`apps/web/src/processors/api.ts:180`). A server that flips `per-job` to `full-project` would get the epoch key wrapped to it unless the UI shows and confirms the access mode.
3. pydicom on hostile compressed DICOM in the TotalSegmentator image, and Cornerstone's decode worker on oversized frames.
4. Garage's maximum single-PUT size (makes M6 worse if there is none).
5. Races:
   - `purge.tombstone_orphans` (no project lock) racing an annotation that references a derived asset older than one day;
   - reset-identity racing `admit`.
6. `purge_project_task` gives up after 20 attempts, and no reconciler removes orphaned `p/{id}/` prefixes.
7. Procrastinate keeps invitation and request email jobs for 72 h after a project is crypto-shredded; a queued invitation may still be sent.
8. The `data:` URL of the mapping download may be kept in browser download history.
9. A lock during an upload may leave ingest workers holding plaintext.
10. The `existing()` id-taken oracle reveals a UUID's existence in another project or site (409/403 instead of 404).
11. Inside the containers: the Garage v2.4.1 admin `/metrics` endpoint without a `metrics_token`, and the Caddy admin API on 127.0.0.1:2019.

## Tracking and resolution

Each finding was fixed, or recorded as a documented limit, by a Phase 1b work package before gate G2 (`docs/plan/README.md`). The **Resolution** column names the test that proves a fix (Python tests as `file::function`, Vitest and Playwright tests as `file › "title"`; paths from the repository root) or the section that documents a limit ("threat model" is [threat-model.md](threat-model.md), "arch" is `docs/architecture.md`). Recorded in WP-50, after WP-38 to WP-49 had landed.

| Finding | Work package | Resolution |
| --- | --- | --- |
| H1 | WP-38 | **Fixed.** Storage serves only inert downloads: the single PUT signs `Content-Type: application/octet-stream`, presigned GETs force octet-stream and `attachment`, Caddy's storage site adds `CSP default-src 'none'; sandbox`, `X-Frame-Options: DENY` and `Cross-Origin-Resource-Policy: same-origin`, and the API refuses to start with the storage host at or under the RP ID (arch §8, §17). Tests: `apps/api/tests/test_storage_isolation.py::test_a_put_with_another_content_type_is_refused`, `::test_a_multipart_upload_is_stored_as_an_octet_stream`, `::test_a_presigned_get_is_an_octet_stream_attachment`; `apps/api/tests/test_settings.py::test_an_s3_host_under_the_rp_id_is_refused`; `apps/web/e2e-prod/storage.spec.ts` › "a stored page comes back as an octet-stream attachment under a sandbox CSP", "a browser that opens it downloads it and runs nothing", "without the attachment, the sandbox still gives the page no script, cookies or passkeys". |
| H2 | WP-48 (format: WP-46) | **Fixed.** The SDK needs a trust anchor (`--root` / `YGG_PROCESSOR_ROOT`; trust on first use only with `--tofu`), and grants and full-project wraps are bound to the log root (YGG1 §6.1, §14.2). Tests: `sdk/python-processor/tests/test_runner.py::test_a_forged_log_at_first_contact`, `::test_a_full_project_wrap_opens_only_under_its_root`, `::test_the_pinned_root_must_be_the_configured_one`; `sdk/python-processor/tests/test_cli.py::test_the_trust_anchor_is_required`; `apps/web/src/crypto/processors.test.ts` › "wraps a rotation to the remaining full-project processors bound to the root"; format: `packages/crypto/tests/v11.test.ts` › "bound grants and processor wraps (§6.1)", "trust anchors (§14.2)". The SDK's CLI takes only the root anchor; the admin-key anchor is in both libraries. |
| M1 | WP-43 | **Fixed.** Once an identity exists, every change to the stored bundle or slots is signed by it (YGG1 §11.5), and a device key whose slot fails to open is kept. Tests: `apps/api/tests/test_auth_keys.py::test_an_email_code_session_cannot_replace_the_keys`, `::test_a_change_without_previous_is_refused`, `::test_a_signature_is_good_for_one_change_only`; `apps/web/src/crypto/service.test.ts` › "keeps the device key when its slot fails to open"; `apps/web/e2e/keys.spec.ts` › "a session from an email code cannot replace the keys; the trusted browser still unlocks"; vectors: `packages/crypto/tests/keys.test.ts` › "bundle update vectors", `sdk/python-processor/tests/test_crypto_keys.py::test_bundle_update_vector`, `::test_bundle_update_negative`. The server keeps five replaced versions (`restore-keys`), limited by count, not age. |
| M2 | WP-46, WP-47, WP-49, WP-50 | **Fixed.** YGG1 1.1: context-bound small objects (version 2), key modes by writer, per-row metadata revisions and processor output signatures. Format: `packages/crypto/tests/v11.test.ts`, `sdk/python-processor/tests/test_crypto_v11.py`. Members' data (WP-47): `apps/web/src/crypto/data.test.ts` › "refuses a member-written row sealed with only the epoch public key (M2)", "refuses a series the server moved to another study", "refuses an older enc_meta replayed after a newer one was seen", "refuses an annotation re-targeted to another series or task"; `apps/api/tests/test_data.py::test_members_never_write_sealed_metadata`, `::test_metadata_revisions`; `sdk/python-processor/tests/test_runner.py::test_inputs_bound_to_another_parent_are_refused`; `apps/web/e2e/binding.spec.ts` › "a series moved to another study through the database is not shown". Processors' data (WP-49): `apps/web/src/crypto/data.test.ts` › "refuses a processor's payload the processor did not sign (M2)", "decrypts a processor's asset only with its signature over the key and header (M2)"; `apps/web/src/crypto/processors.test.ts` › "refuses lines the job's processor did not sign, or of another job (M2)"; `apps/api/tests/test_processor_outputs.py::test_processor_writes_must_be_signed`; `sdk/python-processor/tests/test_runner.py::test_every_output_is_signed`; `apps/web/src/annotate/AnnotateSection.test.tsx` › "shows a proposal that does not verify as such, and it cannot be accepted (M2)". The version 1 functions refuse the context-bound types (WP-50): `packages/crypto/tests/stream.test.ts` › "version 1 refuses the context-bound types of YGG1 1.1", `sdk/python-processor/tests/test_crypto_stream.py::test_version_1_refuses_the_context_bound_types`, and the `context-bound-*` negatives of `small-objects.json`. What the binding leaves to the server is threat model limits 3 and 19; the SDK's processor-written inputs are limit 20. |
| M3 | WP-49, G2 batch 3 | **Fixed.** A per-job grant covers only objects the triggering member verified to lie inside the job's target (`jobInputs`); a derived asset only when a verified payload names it; the run dialog shows the scope. Test: `apps/web/src/processors/inputs.test.ts` › "grants only what lies inside the target, whatever the listings say (M3)". Annotations on a processor's derived asset are left out of a scope (arch §4.6). **The WP-49 fix did not hold** against a server that answers a single-row request with another row (pre-G2 review finding G2-M1, and G2-M2 for exports): the granted ID was the response's. Fixed in G2 batch 3: readers take the ID they asked for (`fetchRow`, `apps/web/src/data/verify.ts`), and a member's derived asset opens against its series, which must lie inside the target. Tests: `apps/web/src/data/verify.test.ts` › "per-job scope (G2-M1)" and "export scope (G2-M2)". |
| M4 | WP-41 | **Fixed.** A sequence under a composite action becomes Z (X for X/D), one under D gets one dummy item, and only K, C and U walk into items (arch §3). Tests: `packages/deid/tests/leaks.test.ts` › "removes %s" (ContentSequence, InstitutionCodeSequence, OperatorIdentificationSequence and the other probes), "lists removed, emptied and replaced sequences once, not their contents". |
| M5 | WP-41 | **Fixed.** Attributes no rule lists are removed by VR, groups 0000, 0002 and 0004 in the data set are removed, and eight supplementary X rules were added (`PROFILE_VERSION` 2). Tests: `packages/deid/tests/leaks.test.ts` › "removes %s" (an UN item, group 0002, alternative-calendar dates and the other probes), "keeps every supported option's output free of the planted UN item". |
| M6 | WP-39 | **Fixed.** A presigned PUT signs `Content-Length` and `x-amz-checksum-sha256`, a part URL its length, and completion checks the SHA-256 (409 `checksum-mismatch`). Tests: `apps/api/tests/test_upload_integrity.py::test_the_put_url_cannot_replace_a_completed_object`, `::test_a_put_with_more_bytes_than_declared_is_refused`, `::test_a_part_with_more_bytes_than_declared_is_refused`, `::test_an_annotators_derived_slot_is_bound_too`, `::test_completion_refuses_an_object_whose_checksum_differs`, `::test_completion_refuses_multipart_bytes_whose_checksum_differs`; `apps/api/tests/test_processor_outputs.py::test_output_urls_store_only_the_declared_bytes`; `apps/web/src/data/assets.test.ts` › "rejects a downloaded object whose SHA-256 differs from the row". |
| M7 | WP-40 | **Fixed.** A derived asset that a live annotation's revision names answers 409 `asset-in-use`; otherwise only its creator or an admin deletes it. Tests: `apps/api/tests/test_asset_authz.py::test_a_derived_asset_an_annotation_references_cannot_be_deleted`, `::test_only_its_creator_or_an_admin_deletes_a_derived_asset`, `::test_retention_keeps_a_referenced_asset`. |
| M8 | WP-38 | **Fixed.** A `pnpm patch` of the DICOM image loader sends 8-bit colour JPEG Baseline to the worker codec and removes the Blob and `data:` path; the CSP is `img-src 'self'` (arch §4.7). Tests: `packages/cornerstone/tests/jpegBaseline.test.ts` › "go to the decode worker: no Blob, no data: URL"; `apps/web/e2e/viewer.spec.ts` › "a colour JPEG Baseline DICOM displays under the CSP without a Blob or a data: URL". The patch must be re-made on every loader upgrade. |
| M9 | WP-44 | **Fixed.** Eight-digit codes (arch §15, deviation 10), failed checks budgeted per address across codes and networks, IPv6 clients limited per /64. Tests: `apps/api/tests/test_auth_otp.py::test_failed_verifications_across_codes_are_delayed_but_passkeys_still_work`, `::test_ipv6_clients_are_limited_per_64`. |
| M10 | WP-40 | **Fixed.** Audit events carry their site, and a site-scoped member's listing leaves out other sites' events (arch §7). Tests: `apps/api/tests/test_audit.py::test_site_scoped_members_see_only_their_sites_events`; `apps/api/tests/test_authz_sweep.py::test_other_sites_objects_stay_out_of_reach`. Such members then cannot verify the chain: threat model limit 21. |
| L1 | WP-50 | **Documented limit.** Threat model §3 (the worker is no boundary against script of the origin; the answer to reviewer question 9) and limit 8, arch §16, with the decision not to bind the device slot to user verification. |
| L2 | WP-44 | **Fixed.** Requests are limited per address and network, per network and per address in total; a new request voids only codes from the same network, and three stay live. Test: `apps/api/tests/test_auth_otp.py::test_another_networks_requests_neither_void_nor_block_the_victims_code`. |
| L3 | WP-42 | **Fixed.** NRRD headers rewritten from an allowlist with payloads cut to the declared voxels, JPEG markers allowlisted, PNG IDAT and iCCP cleaned, Clean Descriptors folding case and diacritics. Tests: `packages/deid/tests/residual.test.ts` › "NRRD residual text (L3)", "JPEG residual text (L3)", "PNG residual text (L3)", "Clean Descriptors (L3)". Text inside ICC profile tags stays (structure checked, not rewritten). |
| L4 | WP-42 | **Fixed.** Every inflation bounded by the declared size plus 64 KiB, DICOM element lengths checked, labelmaps parsed in a worker, frames limited to 16384 pixels a side, and the SDK's own bounds. Tests: `packages/deid/tests/bounds.test.ts` › "bounded inflation (L4)", "DICOM element lengths (L4)"; `packages/cornerstone/tests/bounds.test.ts` › "bounded inflation (L4)"; `sdk/python-processor/tests/test_bounds.py::test_read_labelmap_bounds_inflation_by_the_target`, `::test_volumes_refuse_a_dicom_element_whose_length_lies`, `::test_volumes_refuse_frames_larger_than_the_geometry`; the bomb step of `apps/web/e2e/labelmap.spec.ts` › "labelmaps: paint, save, reload, and a processor proposal". A processor calling pydicom or nibabel directly gets no bounds. |
| L5 | WP-39 | **Fixed.** Pending assets record their creator, who alone gets new URLs or completes them. Test: `apps/api/tests/test_upload_integrity.py::test_only_the_creator_gets_urls_for_a_pending_asset`. |
| L6 | WP-39 | **Fixed.** The stale-upload sweep clears `upload_id`, a slot on a dropped upload starts a new one, and abandoned pending assets free their quota. Tests: `apps/api/tests/test_upload_integrity.py::test_a_slot_on_an_upload_storage_dropped_starts_a_new_upload`, `::test_a_slot_after_the_stale_upload_sweep_starts_a_new_upload`, `::test_the_abandoned_upload_sweep_frees_the_quota`. |
| L7 | WP-41 | **Fixed.** Formula-like cells are prefixed with `'` on export and restored on import, with a warning. Tests: `apps/web/src/upload/mapping.test.ts` › "neutralises formula-like cells and reads them back", "reports whether a mapping holds formula-like cells". |
| L8 | WP-45 | **Documented limit, with a build check.** SRI covers what `index.html` and the import map name, not workers, their imports or the `.wasm` codecs, which `SHA256SUMS` and reproducible builds cover: threat model §4 "Injected code" and limit 2, arch §17. Test: `apps/web/scripts/sums.test.ts` › "fails on a script or codec that is missing or altered", "fails when a script names a codec the build does not contain". |
| L9 | WP-43 | **Fixed.** Lock clears the mutation cache, and recovery codes never travel as mutation variables or results. Test: `apps/web/src/crypto/keys.test.ts` › "leaves no recovery code in the mutation cache". |
| L10 | WP-43 | **Documented limit.** A new recovery code keeps the bundle key; only an identity reset retires a compromised code, as the dialog now says: arch §16, threat model limit 22. Test: `apps/web/e2e/keys.spec.ts` › "a new recovery code replaces the old one, and the dialog says what that does not undo". |
| L11 | WP-43 | **Fixed.** An identity reset ends every session of the account, deleting a passkey the sessions it opened, and "sign out everywhere else" exists. Tests: `apps/api/tests/test_auth_sessions.py::test_an_identity_reset_ends_every_session`, `::test_deleting_a_passkey_ends_the_sessions_it_opened`, `::test_sign_out_everywhere_else`; `apps/web/e2e/keys.spec.ts` › "sign out everywhere else ends the other sessions only". |
| L12 | WP-38 | **Fixed.** `__Host-` cookies with `Path=/` and no Domain; a request with either cookie twice is refused (401 `duplicate-cookie`). Tests: `apps/api/tests/test_auth_sessions.py::test_a_duplicated_session_cookie_is_refused`, `::test_legacy_cookie_names_no_longer_authenticate_and_are_cleared`; `apps/api/tests/test_auth_otp.py::test_sign_in_happy_path_sets_session_cookies`. |
| L13 | WP-44 | **Fixed.** A strict dot-atom grammar with a `parseaddr` round trip, lower-cased addresses, `+tag` counted as its base mailbox. Tests: `apps/api/tests/test_auth_otp.py::test_address_variants_are_refused`, `::test_subaddresses_share_the_per_email_limits`, `::test_plain_addresses_are_accepted_and_lower_cased`; `apps/api/tests/test_migrations.py::test_0015_reports_stored_addresses_the_grammar_refuses`. |
| L14 | WP-44 | **Partly fixed, partly documented.** Limits key on the client network and on (address, network); an IPv6 compose overlay and the install guide's "Client addresses" section (arch §17). Test: the smoke probe `deploy/smoke-client-address.py` run by `deploy/smoke.sh`. Clients behind one NAT still share the per-network limit. |
| L15 | WP-44 | **Fixed.** Known and absent addresses do the same work; the mail job decides whether to send (arch §6). Tests: `apps/api/tests/test_auth_otp.py::test_requests_for_absent_accounts_do_the_same_work`; opt-in `::test_request_timing_does_not_reveal_accounts` (`YGG_PERF=1`). |
| L16 | WP-45 | **Fixed.** Actions pinned by SHA, images by digest, top-level `permissions: contents: read`, and the release verification pinned to `release.yml@refs/tags/<tag>` (arch §13). Test: `scripts/check-workflows.test.ts` › "fails on tag-pinned actions, missing release comments and unpinned images", "requires top-level permissions that grant no write", "passes the repository's workflows" (part of `make lint`). |
| L17 | WP-45 | **Fixed.** Every production service drops all capabilities, has `no-new-privileges` and a read-only root; secrets are files (`*_FILE`); Caddy and Postgres run unprivileged (arch §17). Test: `check_hardening` in `deploy/smoke.sh`. The dev compose file is not hardened. |
| L18 | WP-50 | **Fixed and documented.** A trust entry that exists but does not open raises the `unreadable` alert and blocks the project; a damaged seen-keys entry makes every key wrap wait for a safety code. Tests: `apps/web/src/crypto/projects.test.ts` › "alerts on a trust entry that exists but does not open, and keeps blocking (L18)", "reports seen keys that do not open as unreadable, not as none (L18)". That first contact is visible to the server: threat model §3 and limit 3, arch §16. |
| L19 | WP-50 | **Documented limit.** Threat model §4 "Removed member" and limit 17, arch §16. |
| L20 | WP-50 | **Fixed.** `parametersHash` is `HMAC-SHA256(K, "YGG1 parameters-hash" ‖ plaintext)` under the parameters' key, which members derive from the epoch secret (YGG1 §4.2); members' clients open a job's parameters and flag results whose hash differs, a plain SHA-256 included. Tests: `packages/crypto/tests/v11.test.ts` › "job parameters' hash (§4.2, L20)" and `sdk/python-processor/tests/test_crypto_v11.py::test_parameters_hash_is_an_hmac` (vectors `parameters-hash.json`); `sdk/python-processor/tests/test_runner.py::test_a_job_runs_end_to_end`; `apps/web/src/crypto/processors.test.ts` › "seals input keys and parameters to the registered key of a per-job processor"; `apps/api/tests/test_processor_outputs.py::test_job_end_to_end` (`statedParametersHashes`). |
| L21 | WP-39 | **Fixed.** Deletions are stamped with `clock_timestamp()` after the project lock. Test: `apps/api/tests/test_upload_integrity.py::test_a_deletion_that_waited_on_the_lock_is_stamped_after_it`. |
| L22 | WP-50 | **Fixed.** Revoking or removing a processor appends one `job.cancel` event per job it cancels, by the admin who did it. Test: `apps/api/tests/test_processors.py::test_revocation_audits_every_cancelled_job`. |
| L23 | WP-46 | **Documented limit.** Invitation records keep the email (decided in WP-46): YGG1 §14.4, arch §4.8 and §16, threat model limit 18. |
| I1 | WP-38 | **Fixed.** The dev and E2E servers send production's CSP and headers. Tests: `apps/web/scripts/devHeaders.test.ts` › "allows exactly the page's inline scripts by hash", "is production's policy plus the dev server's websocket". |
| I2 | WP-50 | **Fixed.** With encrypted manifest text, the export says that the file holds it in plaintext and waits for a confirmation; arch §4.7 corrected. Test: `apps/web/src/wizard/TemplateActions.test.tsx` › "asks before exporting encrypted text in plaintext (I2)". |
| I3 | WP-50 | **Documented.** The receipt's `standard` and `riskFlags` stay plaintext and are listed in spec §4, with the reason in spec §7 and arch §3 (moving the required `riskFlags` would break `deid/receipt-v1`, and the receipts are the assurance record admins read). |
| I4 | WP-44 | **Fixed.** The Vite proxy drops `Forwarded` and `X-Forwarded-Proto` and sets `X-Forwarded-For` from the connection, which the dev API trusts only from 127.0.0.1 (arch §6). Checked by hand (35 spoofed requests); no automated test. |
| Sweep coverage gap | WP-40 | **Fixed.** The sweep has a site-scoped actor, every project status and real other-site objects. Tests: `apps/api/tests/test_authz_sweep.py::test_other_sites_objects_stay_out_of_reach`, `::test_project_gates_in_every_status`. |
| Unconfirmed 1 | WP-38 | **Settled for the new layout.** On the smoke stack a stored page gets no PRF result (opaque origin) and no cookies; the old `s3.<rp-id>` layout is refused at start. Test: `apps/web/e2e-prod/storage.spec.ts` › "without the attachment, the sandbox still gives the page no script, cookies or passkeys". |
| Unconfirmed 2 | WP-48 | **Closed.** Not reproducible on `main` (the access came from the local file); the server's manifest entry and copy are now checked, full-project access needs a confirmation, and members check the served descriptor bytes. Tests: `apps/web/src/processors/trust.test.tsx` › "refuses an entry whose server copy says full-project for a per-job file, unsigned", "needs the confirmation for full-project access before signing", "verifies the exact bytes against the signed hash, the document, entry and access". |
| Unconfirmed 3 | WP-42 | **Confirmed, then fixed.** The SDK refuses oversized frames before decoding and the viewer frames over 16384 pixels a side. Test: `sdk/python-processor/tests/test_bounds.py::test_volumes_refuse_frames_larger_than_the_geometry`; the browser case was a throwaway probe. |
| Unconfirmed 4 | WP-39 | **Measured.** Garage accepts single PUTs of at least 8 GiB; since M6 the signed `Content-Length` bounds every PUT (arch §8). A probe, no test. |
| Unconfirmed 5 | WP-40 | **Fixed.** The orphan sweep takes each project's lock, and `admit` locks the account row. Tests: `apps/api/tests/test_asset_authz.py::test_the_orphan_sweep_waits_for_a_revision_written_meanwhile`; `apps/api/tests/test_members.py::test_an_identity_reset_and_an_admission_do_not_interleave`. |
| Unconfirmed 6 | WP-40 | **Fixed.** A daily reconciler purges the storage prefixes of deleted projects. Test: `apps/api/tests/test_purge.py::test_the_reconciler_removes_a_deleted_projects_leftovers`. |
| Unconfirmed 7 | WP-40 | **Fixed.** A shred deletes the project's invitation jobs, and email tasks re-check at send time. Tests: `apps/api/tests/test_purge.py::test_a_shredded_projects_invitation_is_not_sent`, `::test_an_invitation_revoked_before_sending_is_not_sent`, `::test_a_request_email_needs_the_request`. |
| Unconfirmed 8 | WP-41 | **Confirmed in Chromium, then fixed there.** Chromium saves through the File System Access dialog; other browsers fall back to a `data:` URL with a warning. Tests: `apps/web/src/upload/mapping.test.ts` › "writes through the File System Access save dialog where it exists", "falls back to a data: URL download elsewhere". Safari was not tested. |
| Unconfirmed 9 | WP-43 | **Fixed.** Lock aborts the upload, ends its ingest workers and drops the plaintext; the upload resumes after unlocking. Test: `apps/web/e2e/upload.spec.ts` › "a Lock during an upload ends its ingest workers; after unlocking the files are read again and it resumes". |
| Unconfirmed 10 | WP-40 | **Fixed.** An ID taken in another project or site answers 409 `id-taken` like any other (arch §7). Test: `apps/api/tests/test_data.py::test_an_id_taken_anywhere_gets_one_answer`. |
| Unconfirmed 11 | WP-45 | **Confirmed, then fixed.** Garage's metrics need a token, Caddy's admin API is off, and Garage's RPC and admin ports are not reachable from Caddy. Test: `check_hardening` in `deploy/smoke.sh`. |
