# Threat model

This is the model the G2 review is asked to check. It states what Yggdrasil 4 protects, against whom, how, and where the protection stops. Section numbers refer to the platform specification (spec §n), `docs/architecture.md` (arch §n) and the YGG1 format (`specs/ygg1/README.md`, YGG1 §n).

## 1. What is protected

| Asset | Where it lives | Protection |
| --- | --- | --- |
| Image content (DICOM, NIfTI, NRRD, PNG, JPEG) | Object storage, as YGG1 containers | De-identified in the uploader's browser, then encrypted per asset (YGG1 §3) under a per-object key |
| Metadata describing a patient, study, series or image (pseudonym, demographics, form answers, shifted dates, DICOM headers) | Postgres, `enc_meta` of each row | Small objects (YGG1 §4) under the row's object key |
| Annotation bodies and selectors; reviewers' reasons; encrypted manifest text; protocol and notes | Postgres | Small objects under per-object keys |
| Project epoch private keys | Postgres, as wraps | HPKE-wrapped to each member and full-access processor (YGG1 §12.3); each older epoch sealed to the next (§12.4) |
| Identity private keys (X25519, Ed25519) | Postgres, as the key bundle | Sealed under a random bundle key, which each slot wraps: passkey PRF, a non-extractable device key, a 24-word recovery code (YGG1 §11) |
| The project secret of the de-identification UID mapping | Postgres | A small object under the epoch key; uploaders derive UIDs and per-patient date shifts from it (arch §3) |
| The integrity of membership, keys and manifests | Postgres, the signed log | Admin-signed records in one hash chain per project, replayed and pinned by every client (YGG1 §13, §14) |
| Real patient identifiers | Never on the platform | Pseudonyms are typed by the uploader; the mapping file stays on the uploader's device (spec §4) |
| Export archives (owner decision, 6 October 2026; planned in WP-54b to WP-54g) | The export bucket on the host (destination `host`), or the export worker's own storage (destination `worker`) | **None at rest: a plain zip**, deliberately. Only project admins start exports; the keys reach only the export worker the project registered; the link's token is stored as a hash; the archive expires (1–30 days) and is then deleted, or earlier on revocation (arch §18) |

The server keeps, in plaintext, exactly the columns spec §4 lists: sizes, counts, timing, modality types, task progress, membership, the signed records, the export metadata, and the account data needed to sign people in. Superadmins and anyone with the database see these. The export archives stored on the host are the one place where the platform keeps content in plaintext (§5, limits 14–16).

## 2. Adversaries

| Adversary | Capabilities assumed | Goal |
| --- | --- | --- |
| **Curious or compromised operator** (the main one) | Reads and writes the database and the bucket; sees every request; runs the email sign-in; serves the web app | Read content; make a client encrypt to keys it controls; forge or roll back membership |
| **Network attacker** | Observes and alters traffic outside TLS endpoints | Read or alter data in transit |
| **Outsider with an account** | Signs in; calls the API directly | Reach projects or data they are not a member of |
| **Member exceeding their role** | A legitimate session and project keys | Write or review what their role forbids; reach another site's rows |
| **Removed member** | Kept whatever they cached before removal | Read data written after removal |
| **Malicious or compromised processor** | Its token and its private keys; the inputs granted to it | Read more than it was granted; tamper with results |
| **Thief of a device or mailbox** | A trusted browser profile, or the email account | Unlock keys; sign in |
| **Malicious dependency or injected script** | Code running in the page | Exfiltrate keys or plaintext |
| **Holder of an export link** | A link someone shared, forwarded or leaked; no account | Download an export, or keep downloading it after it should have stopped |
| **Malicious or compromised export worker** | Its token, its private keys and the grants of the exports it runs | Read more than an export granted; keep archives past their expiry |

## 3. Trust boundaries and flows

- **The crypto worker** (`apps/web/src/crypto/worker.ts`) is the only place private keys exist in a browser. The page asks it for operations and gets back only the plaintext it asked for. It never calls the API: the page fetches ciphertext and hands it over (arch §4.7).
- **Plaintext stays in memory** (ArrayBuffers, canvases); never in a Blob, File, object URL, Cache Storage, localStorage or unencrypted IndexedDB. Local stores (trust state, drafts, the index cache, annotation drafts) are YGG1 small objects or AES-GCM under keys derived from the identity or the device key (YGG1 §10).
- **The server is not trusted for confidentiality** and only partly for integrity: it checks records structurally (it replays the log with the same reference code), enforces permissions and quotas, and stores bytes exactly. Clients verify signatures, the hash chain and every epoch record before they use or encrypt to a key.
- **Processors** pull work over HTTPS with a bearer token. Per-job access (the default) gives them only the object keys the triggering client re-seals to them; full-project access gives them epoch wraps like a member and shows a badge to every member (YGG1 §6.1, arch §4.6, §12).
- **Object storage** sees only ciphertext under meaningless keys (`p/{project}/a/{asset}`), through presigned URLs; the API never proxies content. The export bucket is the exception (below).
- **Export workers** (owner decision, 6 October 2026; arch §18; planned in WP-54b to WP-54g) are a trust boundary of their own. An export is started by a project admin, whose browser grants exactly the selected objects' keys to the export worker the project registered (the same signed `processor` record, bound grants and anchor as processors). The API never decrypts. Two deployments of the same worker:
  - **the hosting server's worker** (bundled): inside the operator's domain. The operator can see the data while it is packaged; the admin is told before confirming and the audit log records it;
  - **an institution-run worker**: keys made and kept on the institution's machine, anchored to the project's root; the host never holds them.
- **Export archives** are plain zips, stored on the host's export bucket (destination `host`, behind a bearer link) or on the worker's own storage (destination `worker`). A link is `https://<app>/x/<token>`: 256 random bits, stored as a hash, checked for expiry and revocation on every request, then redirected to a short-lived presigned GET with WP-38's inert download headers.

## 4. Protections by adversary

**Operator.** Content, metadata and annotation bodies are AEAD-encrypted under keys the server never holds. Epoch keys are HPKE-wrapped to public keys whose binding the signed log establishes; a client wraps or seals only to keys it has replayed from that log. Automatic wrapping happens only for a signed invitation whose invitee keys and account this admin's client has never seen; every other key change waits for an admin who compared a safety code (arch §15 deviation 2, YGG1 §14.3, §15). The log is pinned on first contact; a changed root, a fork or a rollback raises an alert that blocks the project's keys in that browser (YGG1 §14.2). Sign-in by email code never unlocks data (spec §9).

**Network attacker.** TLS everywhere (Caddy with HSTS); cookies `Secure`, `HttpOnly`, `SameSite=Strict`; unsafe methods need the web app's `Origin` (a second CSRF defence). Content is encrypted end to end regardless.

**Outsider and over-reaching member.** Every project route checks one permission against the caller's membership, role, per-member flags and the project's status; non-members get 404, as if the project did not exist; site-scoped members see only their site's rows. WP-37 checks this for every operation of the OpenAPI document and every kind of caller (`apps/api/tests/test_authz_sweep.py`), and that every unsafe operation refuses a foreign or missing `Origin`.

**Removed member.** Removal is a signed record followed by a new epoch (compare-and-swap on the current one); writes under an old epoch are refused, so new data is encrypted under keys the removed member never received.

**Processor.** It receives only granted keys (per-job) or epoch wraps (full-project, visible to all). It pins the project's log, checks its own registration record (keys, entry, access, the SHA-256 of its descriptor) and verifies the epoch record before sealing outputs. Its results are proposals until a reviewer accepts them (unless the task auto-accepts).

**Export link holder and export worker** (planned, arch §18). Only admins start exports (`data.export`, admin role only). The browser grants keys only for objects its verified index holds, so the server cannot widen an export by listing extra IDs; the worker's grants are bound to the project's root. Tokens carry 256 random bits and only their SHA-256 is stored; misses are rate-limited; access logs redact tokens. Expiry and revocation are checked before every redirect, presigned URLs never outlive the expiry, and the export sweep deletes expired and revoked archives and any object in the export bucket without a live export. Downloads are octet-stream attachments under a sandbox CSP on the separate storage host (WP-38). Every step, the disclosure of the bundled worker included, is in the project audit log that all members read.

**Device or mailbox thief.** The mailbox gives an empty account: unlocking needs a passkey, a trusted device or the recovery code. Nor can it replace or wipe the key bundle: every change once the identity exists is signed by it (specs/ygg1 §11.5), and a browser whose device slot fails to open keeps its key (WP-43). An identity reset ends every session of the account, deleting a passkey ends the sessions it opened, and the Security page signs every other session out. Superadmins must use passkeys.

**Injected code.** The app's CSP forbids inline and evaluated scripts (`'wasm-unsafe-eval'` only, for libsodium and codecs). Every script, module preload and stylesheet `index.html` names, and every JavaScript chunk the page imports (through the import map's integrity, where browsers support it), carries Subresource Integrity. Workers do not: browsers check no integrity for a worker's script or for what it imports and fetches, so the crypto worker, the decode, labelmap and volume workers, their chunks and the `.wasm` codecs are covered only by `SHA256SUMS` and the reproducible build, which anyone can compare with what is served (the image build fails if a script or codec is missing from `SHA256SUMS`; review finding L8). Contract validators are precompiled so the CSP needs no `'unsafe-eval'` (arch §17).

## 5. Honest limits

These are known and accepted, and users are told (arch §16, YGG1 §14.4). The review should tell us if any is worse than stated.

1. **Visible metadata.** Sizes, counts, timing, modality types, task progress, membership and the other spec §4 plaintext columns are visible to the operator. Ciphertext lengths reveal plaintext lengths (YGG1 §8).
2. **A malicious operator could ship altered JavaScript.** SRI, reproducible web builds and signed releases with published hashes let others check what is served, but nothing in the browser checks the page itself yet (an optional verifier extension is later work), and SRI never covers workers, where the keys live (§4, "Injected code"). On-prem installation is the option for maximum assurance.
3. **Trust on first use.** A member's first view of a project, and an admin's first view of an invitee's keys, are trusted; safety codes compared out of band detect substitution. The server runs the email sign-in, so it can present keys of its own for a pending invitation (YGG1 §14.4).
4. **Withheld log records.** The server can withhold the newest records; a client never accepts a rewrite of what it has replayed, but cannot detect withholding alone.
5. **Removed members keep what they cached**, including keys of the epochs they held. Forward secrecy for old data would need re-encrypting the blobs (spec §8), which is not offered.
6. **Every member holds the project key.** Site scoping is enforced by the server only.
7. **One epoch secret per epoch.** Member-written objects use keys derived from the epoch secret (arch §15 deviation 3): anyone who learns `S_e` can derive every member-written object key of that epoch. Processor-written objects keep random keys sealed to the epoch.
8. **Trusted devices** unlock for anyone who can use that browser profile and its session; locking clears memory only.
9. **Processors decrypt to disk.** The SDK streams granted assets into a per-job working directory deleted with the job; the processor's machine and its operator are trusted with that plaintext.
10. **De-identification is metadata-only for pixels.** Burned-in text and recognizable features are flagged (risk flags), and the uploader must confirm they checked flagged series; pixels are never altered (no OCR or masking in the MVP).
11. **The descriptor members see is the server's copy**; only the processor checks it against the hash in its signed record (WP-29).
12. **Manifest edits race orphan checks.** An annotation written between the client's orphan count and the publication can still use a removed option (WP-16b); only a server that could read bodies could close this.
13. **Data writes serialize per project**: every data write locks the project row, so the current-epoch check and the quota hold until commit. This bounds write throughput per project, not safety.
14. **Export archives are plaintext at rest until they expire** (owner decision, 6 October 2026; arch §18). An archive on the host can be read by whoever holds its link, by the operator, by anyone with access to the export bucket, and by any backup that includes it, until it is deleted (at most 30 days after it is ready, or at revocation). Mitigations: a separate bucket or prefix, excluded from backups and never listed; deletion at expiry, verified by tests; a link that works only through the API's checks. A link is a bearer secret: forwarding it shares the data.
15. **The hosting server's export worker sees what it packages.** With the bundled worker, the operator can read every object of an export while it is packaged, and the worker takes the project's root from the server, so no anchor protects it from the operator. The admin is told before confirming and the audit log records it. An institution-run worker that stores the archive on its own storage keeps the export zero-knowledge towards the host.
16. **Deletion outside the host is not enforced.** An archive at the `worker` destination, or any copy someone downloaded, is deleted (or not) by whoever holds it; the host only records the worker's confirmation.

## 6. Changes made in WP-37 (hardening)

- **Authorization sweep** over every operation and caller, and the `Origin` sweep (above).
- **Request size limit** (`YGG_MAX_REQUEST_BYTES`, 16 MiB) and `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` on every API answer, independent of the reverse proxy.
- **Key slot changes are compare-and-swap** (`PUT /v1/me/keys` with `previous`): two tabs changing slots at once can no longer drop one change silently.
- **Retention**: tombstoned rows (with their encrypted metadata) and handled project requests can be deleted after a configurable period; clients that synced before the horizon start over (`sync-expired`).
- **The server's log replay is cached** per process and checked against the stored head, so appends no longer replay the whole log.
- **Dependency audits and a secrets scan** of the whole history run in CI (workflow `security`).

## Questions for the reviewers

1. **Derived object keys** (YGG1 §2.1, deviation 3): is `K = PRF(S_e, "YGG1 object-key" ‖ objectId)` with keyed BLAKE2b a sound way to give each member-written object its own key, given the epoch secret `S_e = HKDF(sk_e, …)` (§12.2)?
2. **HPKE context binding** (YGG1 §6.1): pyca's HPKE has no `aad`, so purpose, subject and epoch go into `info` (≤ 128 bytes). Is this binding sufficient for every purpose we use?
3. **Small objects** (YGG1 §4): random 24-byte nonces under per-object keys, AADs binding domain, type, object ID and revision. Any cross-type or replay confusion we missed?
4. **The asset container** (YGG1 §3): STREAM-like chunking with a header hash in every chunk's AAD and a last-chunk flag. Is truncation, extension and reordering resistance complete, including range reads of single chunks?
5. **Key bundles** (YGG1 §11): HKDF from the WebAuthn PRF output, from a BIP39 recovery code (256 bits), and a non-extractable AES-GCM device key. Are the slot constructions and their domain separation adequate?
6. **The signed log and pinning** (YGG1 §13–§14): can a server that controls the email sign-in and the log storage get a client to wrap an epoch key to a key it controls, other than through the limits listed above?
7. **The epoch chain** (YGG1 §12.4–§12.5): sealing `sk_{e-1}` to `pk_e` so that members need only the newest wrap; any weakness in rotation by compare-and-swap?
8. **Safety codes** (YGG1 §15): 30 decimal digits (about 99.7 bits) over both identities. Adequate for out-of-band comparison?
9. **Browser key isolation** (arch §4.7): is one dedicated worker, receiving the PRF output once from the page, a meaningful boundary against script running in the page?
10. **Implementation review** of `packages/crypto` and `yggdrasil_processor.crypto` against the format, and of the worker's verification paths (`apps/web/src/crypto/`).
11. **Export** (arch §18, limits 14–16): per-export key grants to an export worker registered like a processor, a bearer link stored as a hash, and a plaintext archive with a fixed expiry. Is anything worse than the limits state: grant scope, the link (token, redirect, presigned URL lifetime, logs), or deletion at expiry?
