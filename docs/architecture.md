# Architecture decisions

This file records **how** Yggdrasil 4 is built. The specification ([docs/spec](spec/yggdrasil-4-platform-specification.md)) says **what** it does and stays the source of truth for behaviour. Every work package (WP) follows these decisions. To change one, edit this file in the same PR and give the reason; do not silently diverge. Deviations from the specification are listed in §15.

## 1. Sources of truth

| Question | Source |
| --- | --- |
| Product behaviour, roles, data model, UX | `docs/spec/yggdrasil-4-platform-specification.md` (v1.0 baseline) |
| Cross-cutting technical decisions | this file |
| Public formats (manifest, annotations, processors, YGG1) | `specs/` (JSON Schema, RFC-style docs, test vectors) |
| Work breakdown, status, session protocol | `docs/plan/README.md` |

Everything is written from scratch; nothing is copied from Yggdrasil 3.

## 2. Repository and tooling

- **Monorepo.** `apps/{api,web,landing}`, `packages/*` (TS libraries), `plugins/*` (modality and annotation-type plugins), `specs/` (public contracts), `sdk/python-processor`, `deploy/`, `docs/`.
- **TypeScript.**
  - Tooling: pnpm workspaces (versions pinned in the `catalog:` of `pnpm-workspace.yaml`), TypeScript 7 (`tsc` for typechecking only), Biome (lint + format), Vitest, and Playwright from WP-07.
  - Internal packages export `src/index.ts` directly and have no per-package build step; Vite, Vitest and tsc consume the source.
  - Relative imports carry their `.ts` extension (`allowImportingTsExtensions`), so Node's type stripping can run scripts that import workspace packages (for example `make gen` and the seed script).
  - TypeScript 7 ships no JS compiler API. A tool that needs it pins an older `typescript` in its own workspace package (openapi-typescript: 5.9 in `apps/api/package.json`, matching its peer range).
- **Python.** A uv workspace (virtual root `pyproject.toml`), Python 3.14 for the API (stdlib `uuid.uuid7()`), ruff, mypy `--strict` and pytest. The processor SDK targets Python ≥3.10 (§12).
- **One entry point.** The root `Makefile` covers `setup`, `dev-up`, `check`, `fmt` and so on. CI runs the same targets.
- **Library APIs move fast.** Before using a library, read the installed version's types and docs (`node_modules`, site-packages) rather than relying on memory.

## 3. Public contracts (`specs/`)

- JSON Schema 2020-12 files are the source of truth for the manifest, annotation envelope, selectors, annotation-type bodies, per-type task configuration, modality and processor descriptors, and the processor HTTP API payloads.
- `specs/` is the pnpm package `@yggdrasil/specs`.
  - It holds shared `valid/` and `invalid/` fixtures.
  - TS types are generated with json-schema-to-typescript into `specs/src/generated/` and committed; never edit them by hand.
  - It exports Ajv validators (`validate(id, data)`) as standalone code that `make gen` emits, so nothing compiles at runtime and the CSP needs no `'unsafe-eval'`.
  - Schema `$id`s are URNs derived from file paths (`urn:ygg:schema:manifest:1`). Patterns are written to behave identically in ECMA-262 and Python `re`, and `format` is never asserted. `specs/README.md` lists these rules and the semantic rules that JSON Schema cannot express.
- Python validates the same schema files with `jsonschema`. Both languages must return the same verdict on every fixture. The API reads them at runtime from the repository's `specs/` (`ygg_api.contracts`), so a deployment ships that directory with the API.
- `make gen` regenerates all generated code deterministically, and CI fails on any diff.
- Contracts are versioned per schema with semantic versioning. v1 froze at gate G1 (tag `specs-v1.0.0`): a breaking change now needs a new major schema file; additions (a new optional field, a new schema) are minor releases (`specs-v1.N.0`).
- `specs/` stays in this repository; at G1 the user chose not to extract it into a public `yggdrasil-specs` repository yet (§15).
- **Manifest text is plaintext by default** (decided at G1, spec §18). The wizard offers a project-level switch that encrypts names and guideline texts as `EncryptedText`; per-label progress and processors with per-job access then see only IDs. The draft stays plaintext (it is already encrypted in the draft store, with the switch beside it); publishing seals every `Name` and `Text` field as a `manifest-text` small object under the current epoch, and members' apps open them for display (`apps/web/src/wizard/text.ts`). The switch of a published manifest is inferred: any encrypted field means on.
- **Built-in plugin descriptors** are JSON files in their plugin packages (`plugins/modality-*/descriptor.json`, with the de-identification catalog in `deid.json`). The API reads them to check manifest rule 3, as it reads `specs/` (`ygg_api.contracts`), so a deployment ships `plugins/modality-*/` next to the API.
- **Plugin contract** (`packages/plugin-api`, spec §1 principle 3): `ModalityPlugin` and `AnnotationTypePlugin` types, a `PluginRegistry` resolving `id@major` refs, the client-side payload rules (`validatePayload`) and the show-if evaluator (`ShowIf`), `references` (the config IDs a type's bodies use, for rule 6), and `shape` (WP-27: a type whose annotations are drawn shapes names its selector geometry, its labels with colours, and how a body carries a label; viewers draw shapes from selectors, so a type ships no rendering code, and the draft `OverlayRenderer` is gone), `labelmap` (WP-28: a segmentation type's labels with colours, and how a body names its mask asset and segments) and `assets` (the derived assets a body references, which writers list on the revision). Built-in plugins live in `plugins/modality-{volume,image2d,forms}` and `plugins/annotation-{classification,values,geometry,segmentation}` and use only this contract. Annotation types bring their own `SchemaCheck` validators, so third-party types need no runtime schema compilation either.
- **Ingest seam** (WP-21, WP-22, spec §5, §7): a modality plugin's `ingest()` starts a worker that serves an `IngestPipeline` over `@yggdrasil/plugin-api/rpc` (`serveIngest`; the host uses `ingestClient`). The upload page routes each file to the first manifest plugin whose accept rules (restricted to the entries' formats) match its first bytes, starts a pool of up to four workers per plugin and `open`s that plugin's files in each, with each file's path from the picked or dropped folder; calls name files by index. `scan(entries)` parses and groups them into `ScannedSeries` (source patient and study keys, which may identify the patient and never leave the device; the guessed entry among the entries it fits, sequence, format, the files of each asset, and the pixel risk flags read before de-identification). De-identification comes after the uploader assigned pseudonyms, because it writes the pseudonym and the patient's date shift: `review(series, context)` lists what each asset loses (for the review screen), `describe(series, context)` returns the de-identified study and series metadata and the receipt, `prepare(series, i, context)` one asset's plaintext (transferred) and `AssetMeta`. All must be deterministic for the same files and context.
- **Built-in ingest** (WP-22, `packages/ingest`, `@yggdrasil/ingest`): one pipeline for `ygg.volume` (DICOM CT, MR, PT; NIfTI; NRRD) and `ygg.image2d` (DICOM CR, DX, MG, IO, PX; PNG; JPEG), configured per plugin (`IngestConfig`) and de-identifying through `@yggdrasil/deid`. Its accept rules (`@yggdrasil/ingest/accept`) import no DICOM library: they read a DICOM file's Modality by walking the start of its data set, so the two plugins split DICOM files by modality; dcmjs is only in the plugins' worker chunks. Grouping: DICOM by Patient ID, Study and Series Instance UID (one asset per instance, ordered by Instance Number); other formats one series per file, the containing folder standing for patient and study (loose files share one); a detached NRRD header and the data file it names are one asset. The entry is guessed from the DICOM Modality and the entry's ID and name, the sequence from the series description or file name; the uploader can change both, and each study's timepoint (the patient's studies take the manifest's timepoints in order). DICOM goes only to entries with the `ps3.15-basic` profile. The E2E web server (`VITE_YGG_STUB_INGEST=1`) puts the stub ingest of `apps/web/src/upload/stub/` in front of the built-ins' (`withStub`): stub files go to the stub, others to the real pipeline.
- **Upload review** (WP-22, spec §7 steps 4–5): after pseudonyms, the page runs `review` for every series and shows per series the fields removed, emptied, replaced or cleaned (and per file on demand) and the risk flags. A flagged series is uploaded only once the uploader confirms they checked its pixels, or is left out; any series can be left out.
- **Series geometry** (WP-31): once every instance of a DICOM series is uploaded, the uploading client computes its canonical geometry from the assets' metadata (`dicomVolume`, `@yggdrasil/cornerstone/geometry`, specs/geometry/volume-v1.md §3) and re-encrypts the series' `enc_meta` with it (`PATCH`), since processors read volumes on that geometry (WP-30). Series that are not one regular volume get none; NIfTI and NRRD series get none yet.
- **Completion flags** (WP-22, spec §4 patients' plaintext completion flags): `required-series` is `true` when each of the patient's studies holds every series `structure.requiredSeries` requires at its timepoint (rules with `timepoints` apply only to studies at those timepoints), and absent otherwise. The uploading client recomputes it from the index and the new studies once all of a patient's series are uploaded and `PATCH`es the patient; manifests without required series leave the flags alone.
- **Client manifest rules** (WP-15, WP-16): `manifestRuleProblems` in `@yggdrasil/specs` checks rules 1, 2, 4, 5 and 7, and `pluginRuleProblems` in `@yggdrasil/plugin-api` checks rule 3 against a `PluginRegistry`, both with the server's pointers and codes; the shared fixtures in `specs/fixtures/manifest-rules/` hold for both. Rule 6 (orphans) is the server's for tasks and the clients' for options, levels and labels, which live in encrypted bodies (WP-25, WP-16b).
- **Manifest edits after publishing** (WP-16b, `apps/web/src/wizard/`): an admin edits a published manifest as a draft of version n+1 in the setup wizard, started from the published text with its names opened (`openedManifestQuery`) and kept in the encrypted draft store like a first draft; the steps are read-only until an edit starts, and the draft can be discarded. The review step shows the draft's changes (`diff.ts`: modality entries, tasks, and the config items with IDs inside each task). Publishing first runs the clients' half of rule 6 (`orphans.ts`): for each task kept with the same type, the IDs its config no longer defines are those of the type's `references.defined`; the page lists the task's live annotations (`GET …/annotations?task=`), the worker opens their current payloads (`openAnnotations`), and the bodies that name a removed ID (`references.used`) are counted. Any use, or any payload that cannot be read or whose body its type rejects, blocks publishing: nothing is sent and a dialog lists the counts. Server refusals (`orphan` for tasks) and these counts become draft problems of source `server` or `uses`, shown on the step and field they point at until the draft changes; they do not disable the publish button. The check and the publication are not atomic: an annotation written in between can still be orphaned, which the server cannot see. Types this app has no plugin for are left unchecked. The declarations are needed before version 1 only.
- **Built-in registry** (WP-16): `apps/web/src/plugins.ts` registers the three modality plugins and ten annotation types once; the wizard, `FieldRenderer` and later the viewers resolve refs through it. Label lists of the geometry and segmentation types share `LabelsEditor` (`@yggdrasil/annotation-geometry`); the label palette is `LABEL_PALETTE` in `@yggdrasil/ui`, matching the `--ygg-label-N` tokens.
- **Plugin components** (decided in WP-13b): a type's `input` and `configEditor` are React components built from `@yggdrasil/ui`. The host resolves manifest names for them through the `text` prop (`TextLookup`: plaintext, decrypted `EncryptedText`, or a placeholder) and passes its own localized `errorMessage`. Their strings go through FormatJS like the app's: the web catalog extracts `plugins/*/src` too, and `apps/web/src/styles.css` adds the plugins to Tailwind's sources. Descriptor and catalog text (`name`, de-identification labels) stays plugin-supplied English. `FieldRenderer` (`apps/web/src/fields/`) renders tasks and clinical form fields with these components.

- **De-identification** (WP-17, `packages/deid`, spec §7): `@yggdrasil/deid` de-identifies DICOM with the PS3.15 Annex E Basic Profile; WP-18 adds the other formats to the same package. Decided:
  - **Rules** are generated by `make gen` from Table E.1-1 of a pinned edition of the standard (2026c; URLs and SHA-256 in `scripts/gen-rules.ts`, downloads cached in the gitignored `packages/deid/.cache/`, and in CI by `actions/cache`), with keywords and VRs from the PS3.6 registries. A new edition is a change of the pins, then `make gen` and a review of the diff.
  - **Resolution:** an enabled option's K beats another's C; composite codes (X/Z, Z/D, X/D, X/Z/D) take their last code, which keeps any IOD conformant without IOD tables, and X/Z/U* keeps the sequence with its UIDs replaced. Unlisted attributes stay, private ones go, sequences are walked at every level.
  - **C (clean)** by VR: dates move by a whole-day per-patient shift (times of day stay); text keeps everything but the words of the values the profile removes (names, IDs, institutions, dates); values that cannot be cleaned fall back to the Basic action.
  - **Options:** the catalogs offer Retain Longitudinal Modified Dates, Patient Characteristics, Device Identity, Institution Identity and Clean Descriptors. Retain UIDs and Full Dates would undo the UID mapping and the date shift; Retain Safe Private, Clean Structured Content and Clean Graphics need tables or tools the library lacks.
  - **UIDs** become `2.25.` + the first 128 bits of HMAC-SHA256(`deid-uid` secret, UID), via WebCrypto. The date shift is returned beside the dataset, never written into it; a patient's shift is `patientDateShift(deid-uid key, patient ID)` (HMAC-derived, 1–3652 days back, decided in WP-19), so every uploader shifts a patient alike and the shift is stored nowhere, not even in the patient's metadata that processors may be granted. The receipt is the public schema `specs/deid/receipt-v1`, which the API checks on series writes. The secret is 32 random bytes that an admin's app creates when it publishes the manifest (`apps/web/src/projects/deidSecret.ts`), or at an admin's first upload for a project published before WP-21; uploaders only read it.
  - **Other formats** (WP-18) keep what defines and renders the pixels and drop the rest; pixel bytes are copied, never decoded. NIfTI-1/2 (single files): free-text fields emptied, extensions and trailing bytes dropped. NRRD: an allowlist of geometry and encoding fields; a detached header and its data file become one attached file, raw data loses skipped and trailing bytes, other encodings must not skip. JPEG: JFIF (without its thumbnail), ICC (APP2) and Adobe (APP14, whose colour transform decoding needs) stay; other APPn, COM and bytes after EOI go; the EXIF orientation is returned to the caller. PNG: an allowlist of critical, colour and animation chunks. Gzipped input (`.nii.gz`, NRRD gzip encoding) is recompressed, which also drops the gzip header's file name. Malformed or unsupported input fails with `DeidError("format")` rather than passing through.
  - **Receipts of other formats** carry the modality entry's profile (`ps3.15-basic` covers its modality's other formats; `strip-metadata` is for images), no options and no `standard`, and do not name the format, which is encrypted with the asset. `PROFILE_VERSION` covers every profile and format. **Risk flags** are `burned-in-annotation`, `recognizable-visual-features` (attributes), `ultrasound`, `secondary-capture`, `photo` (DICOM modality or SOP class), and `photo` on every JPEG and PNG.

## 4. Cryptography (YGG1)

No primitive is hand-rolled. The authoritative format document is `specs/ygg1/README.md`, written in WP-02 and WP-03. This section fixes its design.

### 4.1 Libraries

- **TypeScript:** libsodium.js (XChaCha20-Poly1305, X25519, Ed25519, keyed BLAKE2b), WebCrypto (HKDF-SHA256, SHA-256, device AES-GCM keys), and `@hpke/core` + `@hpke/dhkem-x25519` + `@hpke/chacha20poly1305`. Recovery codes use `@scure/bip39`.
- **Python:** PyNaCl, and pyca `cryptography` ≥47 for HPKE and HKDF.
  - pyca's HPKE has no `aad` parameter, so context is bound through `info`.
  - Use `pyhpke` only if pyca turns out to lack a needed feature.
- **HPKE** (RFC 9180): DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, ChaCha20-Poly1305, base mode, single-shot. Wire format is `enc ‖ ciphertext`. RFC 9180 test vectors run in CI in both languages.

### 4.2 Key hierarchy

1. **Identity.** Each user has X25519 (encryption) and Ed25519 (signing) keypairs, generated in the browser.
2. **Key bundle.**
   - The identity private keys are encrypted under a random 256-bit bundle key.
   - Independent slots wrap the bundle key:
     - `passkey-prf`: HKDF of the WebAuthn PRF output;
     - `device`: a non-extractable WebCrypto AES-GCM key kept in IndexedDB;
     - `recovery`: a 24-word BIP39 code, put through HKDF.
   - The server stores the bundle and its slots as opaque bytes.
3. **Project epochs.**
   - Each epoch `e` has an X25519 keypair (`pk_e`, `sk_e`), created in an admin's browser.
   - An admin-signed epoch record publishes `pk_e`.
   - `sk_e` is HPKE-wrapped to every member (and every full-access processor). `sk_{e-1}` is sealed to `pk_e` (the chain), so a member needs only the latest wrap.
   - Removing a member, or revoking a full-access processor, creates epoch `e+1` via compare-and-swap on the expected current epoch.
4. **Object keys.** Every encrypted object (asset, entity metadata, annotation body, project secret) has its own 256-bit key.
   - **Derived:** objects written by members use `K = KDF(S_e, object ID)`, where the epoch secret `S_e` is derived from `sk_e` with HKDF and the KDF is keyed BLAKE2b (synchronous, so bulk decryption stays cheap).
   - One key covers an object's container and its small objects: an asset's bytes and its `enc_meta` share the asset key.
   - **Sealed:** objects written by processors, which are not members, use a random `K`, HPKE-sealed to `pk_e`, with object ID and epoch bound in `info`.
   - Every object row records `(epoch, key mode)`.
   - Sealed keys live in Postgres, never inside blobs. Re-sealing and crypto-shredding therefore never touch object storage.
   - The server rejects writes whose epoch is not the current one.
5. **Object IDs** of encrypted objects are UUIDv7, generated by the client because they are bound into the ciphertext. The server validates their format and uniqueness.

### 4.3 Asset container

- Plaintext is split into 64 KiB chunks, each sealed with XChaCha20-Poly1305.
- **Header** (fixed size): magic `YGG1`, version, chunk size, plaintext length, 15-byte random nonce prefix, epoch, key mode.
- **Nonce** = nonce prefix ‖ u64 chunk index ‖ u8 last-chunk flag.
- **AAD** = `"YGG1"` ‖ SHA-256(header) ‖ asset UUID ‖ chunk index ‖ last flag. Tampering with the header, reordering chunks, swapping chunks between assets, or truncating the stream all fail authentication.
- **Edge cases:**
  - an empty plaintext is a single empty final chunk;
  - a length that is an exact multiple of 64 KiB ends with a full final chunk, not an extra empty one;
  - bytes after the final chunk are an error.
- Chunk `i` starts at `header_len + i × (65536 + 16)`. Viewers fetch only the chunks they need with HTTP Range requests.

### 4.4 Small objects

Entity metadata (`enc_meta`), annotation bodies, manifest text marked as encrypted, and audit reasons all use XChaCha20-Poly1305 under the object key, with a random 24-byte nonce. The AAD binds the domain, object type, object ID and revision.

### 4.5 Signed membership log and trust

- Admins Ed25519-sign the following records. The server stores the exact signed bytes and checks them structurally; clients verify them:
  - invitations, role changes, removals, admin promotions;
  - epoch records;
  - manifest versions;
  - processor registrations.
- The records form **one hash-chained log per project** (`seq`, `previous` = hash of the record before), which also carries a genesis record and member-key bindings (specs/ygg1 §13–§14). The server appends with compare-and-swap on the log head and stores the record and signature bytes exactly.
- The server's structural check replays the log with the Python reference implementation (`yggdrasil_processor.crypto`, a dependency of the API), so YGG1 stays implemented once per language. The project's creator, named when the shell is created, posts the genesis record.
- The admin set is derived from the log, rooted at the project creator. Clients pin the root on first contact (TOFU) and alert on any change.
- **Endpoints pair a record with what it needs:** admitting a member is a `member-key` record plus the wrap; removing one is a `removal` record plus the epoch rotation; keying is the first `epoch` record. Invitees with keys and members whose identity was reset both wait as `awaiting_key`.
- **Lifecycle:** epoch 1 moves a project `shell → keyed`; it becomes `active` (one way) once two admins of the log hold a wrap of the current epoch. Only `active` memberships see a project; pending ones see only `GET /v1/me/invitations`.
- **Automatic key wrapping** happens only for an admin-signed invitation whose invitee key the admin's client has never seen.
- **Any key change** (an identity reset, a new key for a known member) needs an explicit admin confirmation that shows a safety code covering both people's public keys (§15).

### 4.6 Processor access

- **Per-job (the default):** the triggering client re-seals only the input object keys to the processor's X25519 key.
- **Full-project:** the processor receives epoch wraps like a member. This is shown to every member as a badge.
- Processors pin the admin keys at registration and verify epoch records before sealing outputs to `pk_e`.

### 4.7 Browser keys and plaintext

- All private key material lives inside **one crypto Web Worker**. The main thread asks the worker for operations and receives only the content it requested. WebAuthn runs on the page, so the PRF output crosses into the worker once.
- **Plaintext exists only in memory:** ArrayBuffers, ImageBitmaps, canvases.
  - It is never placed in a `Blob`, a `File` or an object URL.
  - It never goes into the Cache API, localStorage or unencrypted IndexedDB.
  - The only exception is a user-initiated export (Phase 2).
- Drafts and caches written to IndexedDB are encrypted, either with object keys or with a non-extractable device key.
- **One crypto worker per tab** (`apps/web/src/crypto/`), reached through a small typed `postMessage` RPC (`@yggdrasil/plugin-api/rpc`, which keeps error codes; plugins' ingest workers use it too). Tabs unlock independently; a manual lock or a sign-out in one tab locks every tab (`BroadcastChannel`).
- **The worker never calls the API.** The page fetches ciphertext (bundles, wraps, rows, chunks) and hands it over; the worker returns only the plaintext asked for, transferring its buffer. New key operations go into `crypto/service.ts` behind `requireUnlocked()`.
- **Device keys** live in the IndexedDB database `ygg-keys`, one per account, and only the worker opens it. A trusted device unlocks at app start without asking; after a manual lock it waits for the user until the page reloads.
- **Key slots** are changed by sending the latest bundle with its full slot list to `PUT /v1/me/keys`. Removing a slot needs no key; adding one needs the unlocked bundle key.
- **Project keys** (WP-14): the page fetches a project's log from the worker's cursor (just before its pinned head) and its wrap; the worker verifies and opens them and keeps the epoch keys in memory, exposing only small-object open and seal operations. The **trust store** (IndexedDB `ygg-trust`, `trust-store` small objects under a key derived from the identity, specs/ygg1 §10.1) keeps the replayed log state per project (pinned root and head), a log alert once raised (root changed, fork, rollback, invalid record; it blocks the project's keys in that browser and is never cleared silently) and the member keys seen in any project.
- **Log syncs** (WP-14b): `syncLog(projectId, after, entries)` runs one sync per project at a time and takes the cursor the page fetched from. A fetch that started before another sync (in any tab) moved the head is `log-stale` and refetched, never mistaken for a rollback.
- **Admin operations** (WP-14b, `crypto/service.ts`): the worker signs records on its verified head and replays them before they leave (`signLogRecord`, `admitMember`, `removeMember`, the latter with the rotation wrapped to the replayed recipients). It also owns the wrap policy (`reviewKey`): automatic only for a pending invitation, whose email matches the member's, of keys and an account it has never seen; anything else needs `confirmed` after the admin compared the safety code. The page (`projects/members.ts`) reads the log into the worker before each change and retries `log-conflict`, `epoch-conflict` and `stale-epoch` from a fresh read.
- **Decrypted query data** lives under the TanStack Query prefix `KEYED` (`crypto/keys.ts`); locking removes it with the keys, and with them the viewers' decoded images (`purgeViewers`, §11).
- **Drafts before keying** (WP-15): the worker keeps them in the IndexedDB database `ygg-drafts` as `draft-store` small objects under a second identity-derived key (specs/ygg1 §10.2); the page reads and writes their text (`loadDraft`, `saveDraft`, `deleteDraft`). The setup wizard keeps its manifest draft there as exact JSON text, so imports, exports and publications keep their bytes. Setting a project up is also the worker's: `signGenesis` (creator only, before any verified log) and `createFirstEpoch` (epoch 1 wrapped to the replayed members).
- **Project data** (WP-19, `crypto/data.ts`): `openRows(projectId, kind, rows)` decrypts rows' `enc_meta` (derived keys, or `sealed` keys opened with the epoch key) and validates each document against `entity-meta-v1`; a bad row comes back with its error code and never fails the batch. `decryptChunks(projectId, asset, header, first, sealed)` checks the container header against the row's epoch and key mode, authenticates whole chunks and transfers their plaintext. The page (`apps/web/src/data/assets.ts`) fetches: presigned GETs requested in batches (≤1000, one call per task) and renewed 30 s before expiry, Range reads (6 in flight, ≤64 chunks each) of exactly the missing chunks plus the 37-byte header once per asset, and a byte-bounded LRU of decrypted chunks (256 MiB) in page memory, cleared through `onLock` (`crypto/keys.ts`) when the keys lock.
- **Uploads** (WP-21, `crypto/data.ts`): `sealAsset(projectId, assetId, plaintext)` makes a container header (fresh nonce prefix, current epoch, derived key) and returns it with the container's size and SHA-256, hashing the sealed chunks one at a time without keeping them (`containerDigest`); the plaintext comes back transferred. `encryptChunks(projectId, ref, header, first, plaintext)` seals a run of chunks again under that header, which gives the same bytes, so the upload client produces any range of the container on demand (`upload/sealing.ts`, `containerReader`) and never holds more than the parts in flight. Ingest workers hand the page de-identified plaintext; the page reads the user's own files only through the `File` handles the pickers gave it.
- **Annotation drafts** (WP-26, `crypto/annotationDrafts.ts`, specs/ygg1 §10.4): the task panel's unsaved answers are kept in the IndexedDB database `ygg-annotation-drafts` (opened only by the worker) as `annotation-draft` small objects under each annotation's own derived object key, for the epoch current when written; an entry's only plaintext is its account, project and annotation IDs and that epoch. The page hands the worker the draft text (`saveAnnotationDraft`, `loadAnnotationDrafts`, `deleteAnnotationDraft`); payloads sent to the server are sealed separately with `sealSmall` (`annotation-payload`, bound to the annotation ID and revision).
- **Processor keys** (WP-31, `crypto/processors.ts`): the worker signs registrations (`signLogRecord` with a `processor` record), wraps the current epoch key to a full-project processor (`wrapForProcessor`), signs a processor's removal with the rotation full-project access needs (`removeProcessor`), grants input keys to a per-job processor (`grantKeys`: each object key, derived or opened, sealed with purpose `object-key-grant` for the object's epoch), seals job parameters under a fresh key granted the same way (`sealJobParameters`, small-object type `job-parameters`), and opens job log lines and failure details (`openJobLogs`, `job-log`, validated against `job-log-entry-v1`). Every processor key comes from the verified log, never from the page.
- **The local mapping file** (spec §4: real patient ID → pseudonym, CSV `real_id,pseudonym`) is imported with a file picker and saved through a `data:` URL on a link the user clicks: a user-initiated export of the site's own record, kept out of Blobs and object URLs and never sent.
- **Manifest exports** (WP-15) go through a Blob URL: a manifest is plaintext by design and holds no patient data, so §4.7's Blob rule does not apply to it.

## 5. Encrypted index

- There is no single index blob. Each patient, study, series and asset row carries `enc_meta` plus its epoch and key mode.
- Clients bulk-fetch rows (cursor-paginated, `updated_since`), derive keys and decrypt them in the worker, then search and filter locally.
  - Lists page in `(updated_at, id)` order. With `updatedSince` they include tombstones (`deletedAt`), so clients drop deleted rows from their index.
  - `updated_at` is the writing transaction's start time, so a late commit can carry an older time: clients re-sync from a minute before the newest `updatedAt` they saw and deduplicate by ID.
- Rows repeat their project and site; composite foreign keys keep a child in its parent's project and site, so site scoping is one filter on every table.
- **The index** (WP-19, `apps/web/src/data/`) holds patients, studies and series (`ProjectIndex`: plaintext columns, decrypted metadata, children by parent, pseudonym and clinical-form search); `projectIndexQuery` syncs a copy of the previous index under `KEYED`. Assets are not indexed: `seriesAssetsQuery` lists and decrypts a series' complete assets when a viewer opens it.
- **The decrypted index is cached** in IndexedDB (`ygg-index`, opened only by the worker), sealed under the device key as specs/ygg1 §10.3 defines, on trusted devices only; an entry that no longer opens (a new identity or device key) is deleted, and forgetting the device deletes them all.
- Target: 100k rows decrypted and indexed in under 5 s (WP-19 measured about 1 s in Vitest on node, worker RPC included).
- **`enc_meta` plaintext** follows one public schema, `specs/data/entity-meta-v1` (added by WP-19 as a minor release), because uploaders, the index, viewers and processors all read it. Asset `enc_meta` is immutable (it shares the content's key); patients, studies and series may re-encrypt theirs under the current epoch, last writer wins.

## 6. Authentication and sessions

- **Email OTP.** 6 digits, valid 10 minutes, single use, 5 attempts.
  - Codes are stored as HMAC-SHA256 with a server pepper.
  - Requests are rate-limited per email and per IP (state in Postgres).
  - Responses are identical whether or not the email exists.
  - Sign-in codes go only to existing users.
- **Sessions.**
  - Opaque access token (10 minutes) and rotating refresh token, both stored hashed.
  - The previous refresh token keeps about 30 s of grace; reuse after that revokes the session.
  - Cookies are HttpOnly, Secure, SameSite=Strict. The refresh cookie is scoped to the path `/v1/auth`.
  - Unsafe methods require a matching `Origin`.
  - The SPA refreshes once across tabs (Web Locks), then retries the request once.
- **Passkeys.** py_webauthn 3 on the server and SimpleWebAuthn in the browser.
  - Optional for sign-in, mandatory for superadmins. A superadmin's OTP session is restricted to passkey registration (`SignedIn`); every other route takes `CurrentAuth`, which needs a passkey session for superadmins.
  - The PRF extension unlocks keys.
  - WebAuthn rejects IP addresses as an RP ID, so the dev web app is served at `http://localhost:5173`.
- **Bootstrap.** The first superadmin is created with `ygg-admin create-superadmin <email>`.
- **Project requests** are a public route of the SPA (same origin, OTP-verified email), linked from the landing page.

## 7. API conventions

- FastAPI, Pydantic v2, SQLAlchemy 2 async on **psycopg 3** (`postgresql+psycopg`). No sync database calls in request paths.
- **Alembic:** one linear history, one migration per WP that needs one. CI checks:
  - exactly one head;
  - `upgrade head` + `alembic check` pass;
  - migrations already on `main` are never edited.
- **Routes** live under `/v1`. Errors are RFC 9457 `application/problem+json` with stable `type` identifiers.
- **Models:** request and response bodies extend `ApiModel` (camelCase aliases, unknown members rejected); bytes are standard padded base64. Enum columns are text with a named check constraint (`db.enum_column`).
- **Processor routes** (`/v1/processors/…`) authenticate with a bearer token instead of cookies, so they are exempt from the `Origin` check.
- **Authorization:** one dependency checks a permission against `(project, site)`. Roles are permission bundles (spec §2) plus per-member flags. Project status gates writes: `shell`, `keyed` and `read-only` refuse data writes, `archived` allows only reads, `suspended` nothing. Non-members get 404.
- **Annotations** (WP-25, `ygg_api.annotations`, spec §6). Decided:
  - **Two tables.** `annotations` holds what changes (status, current revision, review, tombstone) and repeats the project, site and the patient, study, series and asset its target lies in, with composite foreign keys like the hierarchy's; `annotation_revisions` are append-only (a trigger refuses updates) and hold the task's manifest version, the status written, the provenance, the referenced derived asset IDs and the `annotation-payload` small object with its epoch and key mode. Status lives on the annotation, so reviewing never re-encrypts a body; each status change is audited.
  - **Transitions:** authors (`annotations.write`) create `draft` or `submitted`, submit drafts, and append revisions to `draft`, `submitted` or `rejected` annotations (a new revision clears the review); reviewers (`annotations.review`) accept or reject `submitted`, `proposal`, `accepted` or `rejected` ones, with an optional `EncryptedText` reason (type `audit-reason`) that the audit event carries too. An accepted annotation is final for its author, who alone deletes non-accepted ones. Processors write through `service.insert_processor_result` (`proposal`, or `accepted` when the task auto-accepts; `sealed` keys).
  - **Shapes** (WP-27): each annotation of a geometry type (`ygg.geometry.*`) is one shape with one label, so a reader keeps any number of them per task and target. The one-per-reader indexes and check leave those types out (migration `0007`, `tasks.several`), and progress and the queue count readers (distinct authors), not annotations.
  - **Checks:** the target is live and in the writer's site scope (assets: complete `source` ones; region level: an annotation of the `regionOf` task); the task ref names a task of that manifest version with the annotation's type, a level matching the target and, at the series and asset levels, the target series' modality entry; the current manifest still defines the task alike. One live annotation per task, target and reader (partial unique indexes). Revisions name their number (`revision-conflict` otherwise), and retried creates and revisions return what the first attempt wrote.
  - **Deletion** of a patient, study, series or source asset tombstones the annotations under it, and deleting an annotation tombstones the region annotations on it.
  - **Orphans** (manifest rule 6): the server refuses a version that removes, retypes, re-levels or rebinds (`modality`, `regionOf`) a task with live annotations (code `orphan`). Options, levels and labels are used inside encrypted bodies, so clients check those (WP-16b).
  - **Queue and progress** read only plaintext columns. The queue orders targets by patient, study ordinal, study, series and asset; it offers required tasks without show-if (their conditions read encrypted answers) at the patient to asset levels, skipping targets the caller annotated and those with `readers` user annotations already.
- **Several permissions in one route:** take the lock with one `require` and check the others with `ProjectAccess.demand` (the asset routes do, since an asset's role decides between `data.upload` and `annotations.write`).
- **Audit:** events are appended in the same transaction as the action they record. They are hash-chained per project and instance-wide (a superadmin action on a project goes into both), each chain serialized by a transaction-scoped advisory lock. The hash encoding is documented in `apps/api/src/ygg_api/audit.py`.
- **Superadmin console** (WP-32, `ygg_api.instance`, spec §13). Decided:
  - **Plaintext only.** `/v1/admin/…` routes take `Superadmin` (a passkey session) and answer from spec §4's plaintext columns: no encrypted metadata, payload, text, reason, wrap or grant ever leaves them. Member routes still treat a superadmin who is not a member as a stranger (404).
  - **Usage** (`usage.py`): `GET /v1/admin/projects` lists every project with its usage (storage as the quota counts it, live patients, studies, series and annotations, active and pending members, active processors, jobs failed or expired in 7 days, the latest audit event) and its recovery state (`re-share`, the only mode at launch, and how many active admins hold the current epoch's wrap); the console sorts and filters it. `GET …/{id}` adds storage by modality entry and role, daily uploads and new annotations from the audit chain, active users over 7 and 30 days (`seen`: signed in or refreshed a session; `contributed`: named by an audit event), task completion (`annotations.progress` over every site), members with emails and last sign-in, processors with job counts, and the latest jobs.
  - **Actions** (`actions.py`), audited in the project and instance chains under the project lock: `PATCH …/{id}/quotas`; `POST …/{id}/status` sets `read-only`, `archived` or `suspended`, `active` only from `read-only`, and resumes a suspended project only to `resumeStatus` (`shell → keyed → active` stay the keys'); `DELETE …/{id}?confirm=<slug>` crypto-shreds.
  - **Crypto-shredding deletes the project row** in one transaction (audited `project.delete` first). Foreign keys cascade to every wrap, chain entry, sealed key, encrypted field, secret, signed record and membership, so nothing can open the stored objects any more; the slug becomes free. `instance.purge_project` (queue `purge`) then deletes the prefix `p/{id}/` and aborts its multipart uploads, right away and again after `s3_presign_expiry_seconds` + 1 min, for PUTs in flight. The audit chains stay (no foreign key); their reasons are ciphertext no key opens.
  - **Audit export** (`audit_export.py`): `GET /v1/admin/audit/export[?project=]` streams NDJSON: a header with the heads (`seq`, `hash`) of the exported chain and of the instance chain from one snapshot, the events, and an end line with the server's own verification. Events leave without their encrypted reason (`hasReason`), so superadmins can check the links but recompute only reason-less hashes; members' `GET …/audit` carries the reasons. `GET /v1/admin/projects/{id}/audit` pages a chain the same way, also for deleted projects.
  - **Health** (`health.py`): `GET /v1/admin/health` probes the database, storage and SMTP (connect, login, NOOP; 3 s each) and reports Procrastinate's queue (due, scheduled, running, oldest due, failures in 24 h, workers with a heartbeat in the last minute), email jobs in 24 h, the version and pending migrations (`alembic_version` against the script heads). `degraded` when a probe fails, no worker is alive or migrations are pending.
  - **Metrics** (`metrics.py`): `/metrics` (outside `/v1`, not in OpenAPI) answers only `Authorization: Bearer $YGG_METRICS_TOKEN` and is 404 without a token. It exposes per-process HTTP counters and durations labelled by operation ID (never a path with IDs) and instance totals read at scrape time; no per-project figures.
- **IDs and pagination:** UUIDv7 everywhere, keyset pagination by ID.
- **Typed client:** OpenAPI is exported by `make gen` into `apps/web/src/api/schema.d.ts` (openapi-typescript) and consumed with openapi-fetch. A drift check runs in CI.

## 8. Object storage

- Any S3 API; Garage in development and in the reference deployment.
- Bulk bytes move only between clients and storage through presigned URLs. The API never proxies content.
- Object keys carry no meaning: `p/{project_id}/a/{asset_id}`.
- **Two configurations:**
  - an internal client for HEAD, DELETE, ListParts, CORS and lifecycle;
  - a presigner bound to the browser-reachable public endpoint.
  - Both use path-style addressing, region `garage`, and botocore `request_checksum_calculation="when_required"`.
- **Bucket configuration** (`ygg-admin storage-bootstrap`):
  - CORS allowing GET/PUT/HEAD and the `Range` and `Content-Type` headers, and exposing `Content-Range`, `Content-Length` and `ETag`;
  - a lifecycle rule aborting incomplete multipart uploads.
- **Uploads** (`ygg_api.data.assets`): a batch slot request records `pending` assets and returns a presigned PUT per asset, or, from `upload_multipart_threshold_bytes` (64 MiB) on, a multipart upload with one presigned URL per `upload_part_size_bytes` (16 MiB) part; asking again re-issues the URLs. Completion is per asset: the server completes a multipart upload from ListParts, checks the size with HEAD, and deletes (or aborts) an object of the wrong size.
- **Upload client** (WP-21, `apps/web/src/upload/client.ts`, reused by labelmaps in WP-28): `uploadAssets(projectId, sources)` asks for slots in batches of ≤1000, PUTs whole objects or parts (≤4 in flight; each a range the source produces again on retry), then completes each asset. Network failures, 408, 429 and 5xx are retried with exponential backoff and jitter (5 attempts); a 403 from storage gets fresh URLs; `already-uploaded` counts as done; `size-mismatch` and `upload-incomplete` upload the asset again under the same ID (3 rounds). Parts stored are remembered by asset ID, so a resumed upload skips them. The orchestrator (`upload/run.ts`) assigns every row its UUIDv7 once per upload and keeps each series' sealed batch (≤32 assets or 64 MiB of plaintext) until it completes, so cancelling and resuming sends the same bytes under the same IDs; after `stale-epoch` it re-reads the keys, tombstones the batch's pending assets and seals it again.
- **Quotas** count the ciphertext bytes of live assets: pending ones at slot time, complete ones again at completion. Tombstoned assets stop counting.
- **Downloads** are presigned GETs valid for `download_url_ttl_seconds` (300 s); they serve Range requests.
- **Derived assets** (decided at G1): assets that an annotation body references, such as labelmaps and processor outputs, are ordinary `assets` rows, so they share the upload, completion, quota, download and purge paths.
  - They are filed under the series of the annotation's target (the target series, or the series of a target asset). Processors name that target in their upload request.
  - A plaintext role column (`source | derived`, to be listed in spec §4) keeps them out of the series' `asset_count`, `total_bytes` and asset listings. Clients reach them through the annotation that references them.
  - Members with `annotations.write` create them through the asset routes (`role: "derived"`, the target series as `seriesId`). Processors create them through `POST /v1/processors/{id}/jobs/{job}/uploads` (WP-29b), which reuses the same slot, completion and quota helpers; their rows are `sealed` and have an empty `enc_meta`, since the frozen upload request carries no metadata (the referencing body describes the asset, and leases omit the optional `meta`). An annotation lists the derived assets its body references (plaintext IDs), and each must be complete, live and filed under its target's series. Downloads take their IDs like any asset's.
- **Data writes lock the project row** (`allowed(..., lock=True)`), so the current-epoch check and the quota hold until commit and an epoch cannot rotate under a write.
- **Purges** (WP-32, `ygg_api.instance.purge`): the sweep (`instance.purge_sweep`, every 15 minutes) tombstones derived assets that are a day old, that no revision of a live annotation references and that no unfinished job wrote (audited `asset.delete`, no actor); deletes the objects of tombstoned assets (aborting their multipart uploads) once `s3_presign_expiry_seconds` + 1 min have passed and sets `assets.purged_at`; and aborts multipart uploads older than a day. Tombstoned rows stay, so clients syncing with `updatedSince` still learn of deletions.

## 9. Background jobs

- Procrastinate runs on the same psycopg pool, so jobs are enqueued in the same transaction as the change that causes them.
- Its schema ships as an Alembic migration, excluded from autogenerate.
- Uses include email, lease expiry, purges after crypto-shredding and of deleted assets, and cleanup of expired OTPs and sessions.
- `jobs.defer(..., delay_seconds=n)` schedules a job for later. The purge sweep also deletes Procrastinate's finished jobs (failures included) after 72 hours.

## 10. Web app

- React 19, Vite, TanStack Router + Query, React Aria Components. Tailwind v4 maps onto the CSS-variable design tokens in `packages/ui`. Icons are Lucide.
- **Routing:** code-based TanStack routes in `apps/web/src/router.tsx` (no generator or generated route tree), each page a lazily imported chunk. Route guards read the `me` query through `ensureQueryData`; route data lives in TanStack Query, not router loaders' caches.
- **API calls** go through the openapi-fetch client in `apps/web/src/api/client.ts`. Its fetch refreshes the session once across concurrent requests and tabs (a Web Lock plus a refresh counter in localStorage), then retries once.
- **Text:** every user-facing string goes through FormatJS (ICU) catalogs. v1 ships English only. Use CSS logical properties (RTL-ready).
- **Accessibility:** the application shell targets WCAG 2.2 AA. axe checks run in component and E2E tests.
- **Guide anchors:** stable `data-guide` attributes on every element a guide or test points at.
- **Licence:** the About dialog links to the exact source of the running version (AGPL §13).

## 11. Imaging and viewers

- The core never assumes a rendering library. Cornerstone3D 5.x (pinned) powers the radiology plugins through `packages/cornerstone`.
- Decrypting loaders hand ArrayBuffers to Cornerstone. Never use `dicomfile:`, `wadouri` URLs, Blobs or object URLs for plaintext. WP-12 proved the approach ([docs/spikes/cs3d-loaders.md](spikes/cs3d-loaders.md)):
  - **DICOM:** a `ygg:<asset UUID>` image loader registers each decrypted Part 10 buffer with `prefetchPart10Instance`, then delegates to `wadouri.loadImageFromNaturalizedMetadata`.
  - **NIfTI and NRRD:** parsed in a worker into `volumeLoader.createLocalVolume` (WP-24).
- **Asset granularity:** one asset per DICOM instance (a multi-frame instance is one asset), one per NIfTI, NRRD, PNG or JPEG file. Range reads serve large single assets.
- **2D images:** `createImageBitmap` and `<img>` need a Blob or a URL for encoded bytes, which §4.7 forbids for plaintext. PNG and JPEG are decoded from ArrayBuffers with **WebCodecs `ImageDecoder`** (decided in WP-23): it takes the buffer itself, ships in Chromium and Firefox, and needs no decoder of our own; the frame is drawn on an OffscreenCanvas to read its pixels (8 bits per sample; a 16-bit PNG is reduced). A browser without it shows a message rather than falling back to a Blob. Pictures whose pixels are all grey become one-sample images, so window/level works on exported radiographs.
- **EXIF orientation** (from `AssetMeta.image.orientation`, WP-18) turns and flips the camera (`setViewPresentation`), never the pixels: image coordinates stay the stored file's, which is what pixel selectors address and processors read.
- **Volume geometry:** `specs` defines one volume geometry for DICOM series (instances sorted by ImagePositionPatient projected on the slice normal, LPS axes) and its mapping from NIfTI qform/sform.
- **Labelmaps** are `nifti+gzip` and aligned to that geometry (WP-28, below).
- The viewer canvas is always the dark `bark-950` surface, whatever the app theme.
- **`packages/cornerstone`** (`@yggdrasil/cornerstone`, WP-23) is the only package that imports `@cornerstonejs/*`. Decided:
  - **Lazy:** its entry exports `StackViewer` and `VolumeViewer` (`lazy` components) and `purgeViewers`; Cornerstone, vtk.js and the tools (≈3.5 MB) load with the first viewer. `apps/web/vite.config.ts` keeps the pre-bundling rules, naming Cornerstone's packages through `@yggdrasil/cornerstone > …`.
  - **Data seam:** plugins cannot reach the API or the keys, so the host passes `ViewerProps.assets` (a series' complete assets with decrypted `AssetMeta`) and `read(assetId, start?, end?)` (the WP-19 `AssetLoader`); `ViewerSlot` takes them as `data`.
  - **One `ygg:` image loader** (`ygg:<asset UUID>`, `?frame=<n>` for multi-frame instances): DICOM through the naturalized metadata store and the decode worker, pictures through `ImageDecoder` with the loader's own metadata provider (no pixel spacing, so no millimetres).
  - **Cache policy:** decoded images share Cornerstone's cache (512 MiB); a viewer releases its series' images, Part 10 instances and sources when it closes, and `purgeViewers` (wired to `onLock` in `data/assets.ts`) drops everything when the keys lock. An open DICOM series is held twice (Part 10 buffers and decoded frames), plus the loader's chunk LRU.
  - **One rendering engine** per page; one viewport and tool group per viewer. The tools' SVG cursors (object URLs, which a CSP without `blob:` refuses) are off (`useCursors`); the viewer sets a crosshair on its canvases. The viewport element is made unfocusable, since Cornerstone cancels every key typed into it: viewer keys are shell shortcuts.
  - **Tests** read rendered pixels through `testHooks.ts`, active only when the page defines `globalThis.__yggViewers` (`e2e/viewer.ts`).
- **Volumes** (WP-24, `packages/cornerstone`): one canonical geometry per series (`specs/geometry/volume-v1.md`), computed by our own code, never by a library's reading of the file. Decided:
  - **DICOM series** are laid out from the assets' metadata (`dicomVolume`, §3). The `ygg:` loader answers the image plane of instances not yet downloaded from that metadata, so Cornerstone's streaming volume needs only the first, middle and last instances before the views appear; the rest stream in through the same loader and decode worker. A series that is not one regular volume (irregular spacing, tilt, several volumes, multi-frame, one slice) opens in the stack viewer with a note.
  - **NIfTI-1/2 and NRRD** are read by `volumeFile.ts` in a worker (`volume.worker.ts`, transferred buffers, gzip through `DecompressionStream`): the affine is chosen as §4 says (sform, then qform, then pixdim), which `nifti-reader-js` does not, so it is not used. The voxels become a Cornerstone local volume; NIfTI and NRRD record no modality, so they get no CT window presets and start on their value range.
  - **Layouts** of `ygg.volume@1`: `mpr` (axial, sagittal, coronal; crosshairs; one window/level synchronized across the three), `mpr-3d` (the same plus a volume rendering with Cornerstone's `CT-Bone` or `MR-Default` preset, rotated with the trackball), `plane` (one plane, switchable; used by hanging protocol cells) and `stack`. Crosshairs are the primary tool in MPR; with another tool primary they stay drawn but fixed.
  - **Planes render as maximum intensity over Cornerstone's minimum slab** (0.05 mm). Composited, that slab's single sample is not fully opaque and the slice shows dimmer (by up to 8 %, depending on where the clipping planes fall); its maximum is the slice value itself.
- **Hanging protocols** (WP-24, `packages/viewer-shell`, spec §5): a plugin declares `hangingProtocols` (grid, cells with a sequence rule and a layout, `linked`); a manifest entry names its default. Opening a **study** shows the protocol of its first entry (manifest order) with series in it; opening a series shows that series alone. Decided:
  - **Assignment** matches a cell's sequence to the manifest sequences' IDs and names, ignoring case and punctuation; cells left empty take the remaining series in manifest sequence order, so projects with other sequence names still fill the grid.
  - **One active cell** owns the toolbar and the shortcuts (`useViewerCell().active`); a cell becomes active when pressed or from its label button. Keys stay unique in the registry.
  - **Linked navigation** is a shared LPS point (`NavigationLink`), not a Cornerstone synchronizer: the shell stays free of rendering libraries, and series with different frames of reference (NIfTI has none) still line up in patient space. A viewer publishes where the user moved it (a plane's focal point, the crosshairs' centre) and follows the others along its normal, without echoing.
- **Viewer shell** (WP-20, `packages/viewer-shell`, spec §5 and §12): `WorkspaceShell` owns the workspace chrome (top bar, collapsible worklist, the viewer area with its toolbar, collapsible task panel) and depends on no rendering library. Decided:
  - **Slots are portals.** A plugin's viewer renders `ToolbarGroup` and `SidePanel` from inside itself; they appear in the shell's toolbar (or the floating palette in focus mode) and below the task panel, keeping the plugin's React context. `ViewerSlot` picks the layout: the user's choice, else the manifest entry's `layout`, else the descriptor's first layout the plugin has a viewer for.
  - **Shortcuts** go through one `ShortcutRegistry` per workspace (`useShortcut`). Keys are canonical (`mod+shift+z`, `?`; `mod` is ⌘ on Apple platforms and Ctrl elsewhere), a taken combination or ID throws `ShortcutConflictError`, and keys typed into text fields or dialogs are not shortcuts. The `?` cheat sheet lists the registry.
  - **Undo** is one `UndoStack` per workspace (`useUndo`): plugins push `{label, undo, redo}` after making a change; `undoScope` (the open item) clears it.
  - **Focus mode** (`F`) hides the zones with `hidden`, so they keep their state. **Phones** (below 48rem) get the viewer full screen and the worklist and task panel as bottom `Sheet`s.
  - The workspace route (`/projects/$projectId/workspace?item=`) is **immersive**: routes with `staticData.immersive` render without the app's header and footer once the keys are unlocked. The worklist is a virtualized `Tree` (`@yggdrasil/ui`) over the decrypted index; its view state lives in the page so the phone sheet keeps it.

- **Task panel** (WP-26, `apps/web/src/annotate/`, spec §6, §12). Decided:
  - **What it shows:** for the open item, one section per level on its path (patient, study, series, and an image of the series), each with that level's tasks in manifest order; series- and asset-level tasks only for the series' modality entry. Region-level tasks are not shown yet (a follow-up of WP-27). The image for asset-level tasks is `?asset=` (from the queue or the panel's picker), or the series' only image. Tasks render with `FieldRenderer`, one field at a time with its status, and show-if reads the reader's answers anywhere on the path.
  - **Autosave** (`session.ts`, `AnnotationSession`, owned by the workspace page so a phone's closed sheet does not stop it): a change is kept on the device after 250 ms (an annotation draft, §4.7), then written to the server at most every 3 s while it changes, as a new `draft` revision (or a create with the client's UUIDv7, or a delete when the answer is cleared). Network failures retry with backoff; the device draft stays until the server has the value. A draft found on the device when its slot loads is recovered when it was made on the server's current revision, and dropped when the server already holds its value.
  - **Conflicts:** a draft made on an older revision, and a save refused with `revision-conflict`, `annotation-exists`, `annotation-accepted`, `id-taken` or 404, re-read the reader's annotation; unless it already holds the reader's value, the field locks and shows both versions with "Keep my answer" (a revision on top of the server's) and "Use the saved answer" (only "Discard my changes" once accepted). Lists older than the session's own writes never overwrite it (`updatedAt`).
  - **Submit** is per section: required, shown tasks must be answered; unsaved values go as `submitted` revisions, saved drafts through `POST …/status`, rejected ones as a new submitted revision. Editing a submitted answer makes it a draft again.
  - **Review mode** (members with `annotations.review`): per section, every non-draft annotation with its author (emails for members who may list members, else "Reader N"), its body read-only, its review and its decrypted reason; Accept and Reject take an optional reason sealed as `audit-reason`.
  - **Queue and progress:** "Next item" (`N`) asks `…/annotations/next`, passing the `after` of the queue item on screen; per-task progress comes from `…/annotations/progress` (tasks with show-if show a count, since their targets depend on encrypted answers).
  - **Keys:** digits pick options of the active task (the one last focused, else the first unanswered choice task) through `AnnotationTypePlugin.numberKeys`, registered per option in the shortcut registry; field changes go on the undo stack, consecutive changes of one field merged.

- **Shapes** (WP-27, spec §6, §12; `packages/viewer-shell/src/shapes.ts`, `packages/cornerstone/src/{shapes.ts,ShapeOverlay.tsx}`, `apps/web/src/annotate/{shapes.ts,ShapeTaskField.tsx}`). Decided:
  - **Seam:** the workspace provides a `ShapeLayer` (React context in `@yggdrasil/viewer-shell`): the shapes of the patient (selector, label colour, editable, own), the armed tool (task, geometry, level, label), the open series (the only one drawn on), the selection, and `add`, `change`, `remove`, `select`, `disarm`; `image` and `onImage` link the stack viewer's current image with the task panel's image (asset-level tasks), through `?asset=` (replaced, 250 ms after scrolling stops). Viewers convert between the screen and selectors; the workspace autosaves (each shape is a session slot holding its whole payload), undoes and deletes.
  - **Our own SVG layer, not Cornerstone's annotation tools** (the WP named them): those keep one global state per frame of reference (a shape drawn on one MR sequence would appear on the others of the study), compute statistics on every change, and tie contours to segmentations. Each view draws an SVG over its canvas through the viewport's `worldToCanvas`; with a tool armed, a capture-phase `pointerdown` on the viewport element takes the primary button (`preventDefault` stops the compatibility `mousedown` the tools listen to), and the other buttons and the wheel stay Cornerstone's.
  - **Selectors:** series-level shapes are `patient-LPS` with `frameOfReference: "series"` wherever world space is the patient's (volume views of every plane, DICOM stacks with positions and orientations); asset-level shapes, and series-level ones on a series of one single-frame image without patient coordinates (pictures, radiographs), are `pixel` (CS image coordinates minus ½, from the image data's origin, direction and spacing; `frame` for multi-frame instances). Other cases say why the view cannot draw (`shape-cannot-draw`).
  - **Which view shows what:** a pixel shape on its image and frame; a patient-LPS point within half the slice spacing of the plane (so a landmark shows in the other MPR views through it), a box where the plane is perpendicular to one of its axes and crosses it, a polygon in its own plane. Boxes are drawn only in views whose screen axes run along the selector space's axes (MPR planes, axis-aligned stacks, EXIF quarter turns).
  - **Interaction:** a point is a click, a box a drag, a polygon clicks closed on its first vertex, a double click or Enter. Without a tool, the reader drags an editable shape's body (move) or the selected shape's handles (reshape). Keys: P, O and G arm the point, box and polygon tasks on screen (the armed one, else the first), digits pick the armed (or focused) geometry task's labels, Escape cancels a shape in progress, puts the tool down or deselects, Delete removes the selected shape, Backspace a polygon's last vertex. Add, move and delete go on the undo stack, which the workspace owns (`WorkspaceShell`'s `undo`); its scope is the open item, no longer item and image.
  - **Others' shapes** show (dashed, read-only) in review mode once submitted; drafts stay their author's.

- **Labelmaps** (WP-28, spec §6, §12; `packages/viewer-shell/src/labelmaps.ts`, `packages/cornerstone/src/{labelmapFile.ts,LabelmapOverlay.tsx}`, `apps/web/src/annotate/{labelmaps.ts,LabelmapTaskField.tsx}`). Decided:
  - **Seam:** the workspace provides a `LabelmapLayer` (React context in `@yggdrasil/viewer-shell`): the masks to show (a `Labelmap`: the canonical geometry and a `Uint8Array` or `Uint16Array` of voxels, i fastest), the armed tool (the mask, the label's voxel value and colour, mode `brush | threshold | eraser`, diameter in millimetres, threshold range), `geometry(seriesId, geometry | null)` (the volume viewer reports the series' canonical geometry once laid out, `null` for a series shown as a stack) and `stroke(key, diff)`. The host owns the buffers, saving, undo (a `LabelmapDiff` per stroke) and slice interpolation; the viewer renders and paints.
  - **Our own layer, not Cornerstone's segmentation tools** (the WP named them): those keep their own labelmap volumes, colour tables and a global undo history (`DefaultHistoryMemo`), while the mask must be the host's buffer on our geometry, serialized as is, with each stroke on the workspace's undo stack. Each volume view draws a canvas over its viewport: every CSS pixel shows the voxel (rounded index of `worldToIndex(canvasToWorld(pixel))`) of the mask's geometry it falls in, so what is drawn is what is stored, in MPR planes of any orientation. With the brush armed, a capture-phase `pointerdown` takes the primary button (as shapes do); a stroke paints discs of the diameter in the view's plane, sampled at half the smallest spacing and mapped to voxels the same way. The threshold brush paints only voxels whose image value (the Cornerstone volume's, at the voxel centre's world position) lies in the range; the eraser writes background.
  - **Values:** while painting, a label's voxel value is its place in the task's list, from 1 (uint8 up to 255 labels); a mask from elsewhere (a proposal) is mapped to those values when the reader starts from it. Saved bodies list the values present (`segments`).
  - **Files** (`@yggdrasil/cornerstone/labelmap`, no Cornerstone import): `writeLabelmap` writes volume-v1 §6's NIfTI-1 (sform and qform both the RAS affine, qfac −1 for left-handed geometries, millimetres, scaling 1/0, empty text fields), gzipped through `CompressionStream`; `readLabelmap` reads with the §4 rules (`readVolumeFile`) and refuses other datatypes and masks off the target's geometry (`sameGeometry`, §6 tolerances).
  - **Saving:** a mask is saved 1.5 s after the last stroke (and before its section is submitted): written, sealed and uploaded as a derived asset of the series (`sealAssetSource`, `uploadAssets`, `role: "derived"`), then the slot of the annotation session takes the body naming it, and the session saves a revision (payload with the `voxel` selector, `assets` from the type's `assets`). Every save is a new asset; older revisions keep theirs. Strokes not yet saved live only in page memory: a closed tab loses them (the slot's device draft names the last saved asset).
  - **Proposals:** processors' labelmaps show read-only on request (the field's Show, or review mode's "Show in the viewer"); "Start from this" copies a proposal into the reader's mask, saved with `derivedFrom` naming it (envelope contract); reviewers accept or reject the proposal itself. `ygg-admin dev-processor-result` writes a processor's result (ciphertext and plaintext IDs) as WP-29b's route will, for fixtures until then.
  - **Scope:** series-level labelmaps on regular volumes; asset-level (2D, `pixel`) masks and series shown as stacks say they are not supported yet.

## 12. Processors

- Processors pull work over HTTPS (spec §10). The processor HTTP API is a public contract in `specs/processor/`.
- **Triggers run in clients**, because the server cannot re-seal keys. MVP triggers are manual and on-upload.
- **SDK** (`sdk/python-processor`, distribution `yggdrasil-processor`):
  - Python ≥3.10, with no dependency on stdlib `uuid7`.
  - Tested on a matrix of Python versions.
  - **Shape** (WP-30): an asyncio runner over `httpx2` (`runner.Runner`, `client.ProcessorApi`) that calls the author's function, sync in a worker thread or async, with a `Job`; one job at a time per process. The CLI is `ygg-processor keygen | public-keys | check | run module:function`, configured by flags or `YGG_PROCESSOR_*` variables (the token only from the environment or a file).
  - **Trust:** the log is replayed from seq 1 on start and on every context reload; a small trust file pins the root (TOFU) and the furthest head seen, and refuses a changed root, a shorter log or another record at the pinned head. The processor's own `processor` record must name its keys, the context's entry and access, and the SHA-256 of the exact `descriptor.json` it runs with; outputs are sealed only to the epoch key whose record the log holds.
  - **Inputs** are decrypted before the function runs: entity metadata and annotation payloads in memory, assets streamed into files under a per-job working directory that is deleted with the job (`AssetDecryptor`, the push-style streaming decrypt). Plaintext on the processor's disk is the processor operator's responsibility, as is running it on a trusted machine.
  - **Outputs** go out after the function returns: assets are encrypted into ciphertext files (fresh key sealed to the epoch), uploaded, completed, then the results are posted and the job completed. On `epoch-mismatch` the runner reloads and verifies the context and seals again (assets keep their IDs, which annotation bodies reference). A cancellation (heartbeat answer) or a lost lease discards the outputs and never fails the job; an exception fails it with sealed details.
  - **Log `seq`** starts at the lease's claim time in microseconds, so lines of a later lease of the same job are never ignored as repeats of an earlier lease's (the contract only requires increasing, non-negative numbers).
  - **Volumes** (`yggdrasil_processor.volumes`, extra `volumes`: numpy, nibabel, pydicom): series as `[i, j, k]` arrays on their canonical geometry (NIfTI in file order, single-frame DICOM sorted along the normal). Labelmaps are written by `labelmap.write_labelmap` (standard library only), byte-identical to the web app's writer (`@yggdrasil/cornerstone/labelmap`), which a live interop test checks.
- **Reference processor:** TotalSegmentator, which is nnU-Net-based, ships its weights, and has a CPU `--fast` mode. A tiny threshold processor drives the CI end-to-end test.
  - Both are examples of the SDK (`sdk/python-processor/examples/`), built from the template `sdk/python-processor/docker/Dockerfile` (TotalSegmentator has its own, with the weights in the image and its usage statistics off).
  - TotalSegmentator writes the structures the bound task defines as labels, named as its classes (`liver`, `kidney_left`…), in one labelmap.
- Outputs start as `proposal` unless the task allows auto-accept.
- **Registration, tokens and jobs** (WP-29, `ygg_api.processors`). Decided:
  - **Registration** checks the signed `processor` record against the request (entry, keys, access), the descriptor against its schema, and the current manifest: the entry exists, the request, the entry and the descriptor name the same access, the entry's trigger is one the descriptor supports, and each output binding names a descriptor output of the bound task's type. The request carries the descriptor parsed, so the server cannot recompute the record's hash of its exact bytes; the processor checks its own descriptor against the record (WP-30) and clients check what they display. A registration ID that is a user's ID is refused, since wraps share one recipient namespace.
  - **Full-project keys:** the admin's client wraps the current epoch key to a new full-project processor with `POST …/processors/{id}/wrap` (the frozen registration request has no wrap); jobs for it are refused until it holds one (`processor-not-keyed`). Rotations then wrap to it like a member.
  - **Revoking vs removing:** `DELETE …/token` stops a processor at once (no token, `revoked`, open jobs cancelled) without a signature; a signed `removal` through `POST …/removals` takes it out of the log, revoking it too, with the rotation that full-project access requires. `revoked` is final; re-register under a new ID.
  - **Tokens** are `yggp_` + 256 random bits (URL-safe), stored as SHA-256. Unknown, rotated or revoked → 401 `invalid-token`; another processor's path → 403; another processor's job → 404.
  - **Inputs** (`processors/inputs.py`): a job's targets at the descriptor's level, their live studies and series (of the descriptor's modalities), those series' complete source assets, and the annotations the descriptor's `annotations` ask for (current revision, plus the derived assets it references); each target must have each required annotation. Inputs are fixed at creation in `job_inputs`. For per-job access the grants must cover exactly these objects.
  - **Grant epochs:** specs/ygg1 §6.1 binds an `object-key-grant` to the object's epoch, so each grant must name the epoch of the object's current key (409 `stale-grant` otherwise); "current epoch" (api-v1 §5) applies to what the client seals now, the parameters (409 `stale-epoch`).
  - **One site per job:** all targets lie in one site (`mixed-sites` otherwise), stored on the job, so site-scoped members list only their site's jobs.
  - **Claims** poll for a queued job every 0.5 s until `wait` ends (no LISTEN connection held per waiting processor) and take it with `FOR UPDATE SKIP LOCKED`, oldest first. Leases last `processor_lease_seconds` (120 s; heartbeats every quarter); lease URLs last `processor_download_url_ttl_seconds` (1 h), since the contract cannot renew them. A job whose inputs were all deleted is cancelled at claim. Heartbeats move only forward (`claimed → running → uploading`); `complete` needs `running` or `uploading`. The periodic task `processors.expire_leases` (every minute) requeues jobs whose lease expired and expires them at the third time.
  - **Audit:** `processor.register|wrap|token|revoke|remove` and `job.create|grant|cancel|claim|complete|fail|requeue|expire`. Grants are audited once per job (`job.grant`); the job's input list (`GET …/jobs/{id}`) names every granted object.
- **Outputs** (WP-29b, `processors/outputs.py`). Decided:
  - **Every output route takes the lease** and locks the project row first (uploads and results `FOR UPDATE`, logs `FOR SHARE`), then the job, so the epoch and the quota hold until commit; the project must be `active`. Anything sealed to another epoch than the current one is 409 `epoch-mismatch`.
  - **Logs** are stored as sent (`job_logs`: `seq`, the line's object ID, its time, epoch, sealed key and ciphertext). A `seq` already stored is ignored before the epoch check, so a retry after a rotation still succeeds. At most 1,000 lines per request and 100,000 per job (409 `log-full`). Members list them with `GET /v1/projects/{id}/jobs/{job}/logs?after=` (`project.read`, site-scoped like jobs); the job detail carries the sealed failure details (`error`).
  - **Outputs are recorded** in `job_outputs` (object, kind, the target it was written for, the lease), which also feeds `outputs` of the `job` payload, in the order written.
  - **Upload targets** must be one of the job's targets or lie inside one (a series, a complete source asset or an annotation in a target patient, study or series), in the job's site, and at the series level or below, since assets are filed under a series. Only `chunkSize` 65536 is accepted (`invalid-chunk-size`).
  - **Results** go through `annotations.service.insert_processor_result` with the job's site as scope. The task must be bound to an output of the processor's entry in the current manifest; any failure of the shared target, task, type or asset checks answers 422 `invalid-output` with pointers under `/body/annotations/{i}`. Referenced assets must be this job's outputs requested for the result's target (`invalid-output`) and complete (409 `upload-incomplete`). The provenance is the manifest entry ID and the descriptor's `version`, the job, the method and the processor's stated `parametersHash` (the server cannot recompute it).
  - **Re-runs** (the WP-25 follow-up): a result supersedes the same processor's live `proposal` and `rejected` annotations of that task on that target written by another job or under another lease of this job (they are tombstoned, audited `annotation.delete`). An `accepted` one stays, so a second result of a one-per-reader task is 409 `annotation-exists` until a reviewer rejects it. Re-posting an annotation ID returns the stored envelope when everything matches (409 `id-taken` otherwise).
  - **Audit:** completed uploads are `asset.upload` and results `annotation.create`, with the processor as the actor.

- **Processor UI and triggers** (WP-31, `apps/web/src/processors/`, spec §10, §11 step 6). Decided:
  - **Entries and registrations are separate steps.** The setup wizard's Processors step edits the manifest's processor entries; "Add from a descriptor file" makes an entry with the descriptor's access and first supported trigger (manual if any) and binds each output to a task of its type, adding a task (named after the processor and output, labels from the output) when the manifest has none. Registering needs the entry in the published manifest, so it happens after publishing: on the project's Processors page (`/projects/$projectId/processors`) or below the entries in the step. The register dialog takes the descriptor file's exact bytes (the record commits to their SHA-256, which the processor checks), the operator's public keys (`ygg-processor public-keys` output) and the entry, checks the entry against the descriptor as the server does (`entryProblems`), signs the record and shows the registration ID and token once. A full-project processor gets the current epoch key right after registering ("Share the project key" retries it).
  - **Tokens and removal:** "New token" rotates (shown once), "Revoke" stops a processor at once, "Remove" signs its removal (with the rotation full-project access needs). Every member sees a badge per active full-project processor (project list, project page, workspace top bar).
  - **Grants mirror `inputs.collect` client-side** (`inputs.ts`): the page lists the target's studies, series of the descriptor's modalities, their complete source assets and the required annotations (with the derived assets they reference) through the member routes and keeps only rows that name the parent they were listed under, so a listing cannot widen what is granted. The server still refuses grants that miss or add an object.
  - **Parameters** are a form read from the descriptor's JSON Schema without compiling it (`parameters.ts`): an object of booleans, numbers, integers, strings and enums with titles, descriptions, defaults and bounds; any other schema is edited as JSON text. Automatic runs use the defaults.
  - **Manual runs** start from the workspace's "Run a processor" (members with `jobs.run`) on the open item at the processor's level (the series, its study or its patient), for processors whose descriptor supports `manual`, whatever the entry's trigger.
  - **On-upload trigger:** once an upload is over, the uploader's page creates one job per new series, study or patient (the processor's level and modalities) for each registered processor whose entry runs `on-upload` (`trigger.ts`, `RunDeps.onUploaded`); the upload page reports what it started. Creating jobs needs `jobs.run`, as the server requires: an uploader without it starts nothing and is told so.
  - **Jobs list:** status (polled while open), inputs and grants, outputs, progress (the latest log line's `progress`), log lines and failure details decrypted in the worker; the creator (with `jobs.run`) or an admin cancels open jobs.
  - **Proposals in the task panel:** each task lists processors' annotations on the section's target, with Accept and Reject for reviewers and, for form-rendered types, "Use this answer", which makes the proposal the reader's value with `derivedFrom` naming it. Labelmap proposals keep their Show and "Start from this" (WP-28); review mode lists proposals as before.

## 13. Testing and CI

- **Real services:** tests use Postgres, Garage and Mailpit from `deploy/compose.dev.yml`, locally and in CI. No SQLite, moto or mocked storage.
- **E2E:** Playwright runs in headless Chrome. WebGL2 in CI needs `--enable-unsafe-swiftshader`. Read OTPs through the Mailpit API. Passkeys use a CDP virtual authenticator (`hasPrf: true`).
- **Workflows:** `web`, `api`, `e2e` and `dco` run with path filters. The `web` workflow includes the `make gen` drift check.
- **API tests** run over `https://test` (httpx withholds `Secure` cookies over http) and isolate tests by truncating tables, so code under test may commit and a test may run the worker.
- **E2E:** the suite starts its own API (port 8180), worker and web server (port 5180) against the database `ygg_e2e` on the compose Postgres; tests create accounts with `ygg-admin create-user` and use fresh addresses.
- **Merging:** a PR merges only when CI is green.

## 14. MVP scope boundaries

- **MVP annotation types** (spec §18):
  - single choice, multiple choice, boolean, ordinal scale;
  - free text, plus number with an optional unit, needed by clinical forms;
  - point/landmark, box, polygon, labelmap.
- **MVP modalities:** volumes (CT, MRI, CBCT, PET/CT; DICOM, NIfTI, NRRD), 2D images (DICOM projection radiography, PNG, JPEG), and forms only.
- **Deferred to Phase 2** (see `docs/plan/later-phases.md`):
  - thumbnails and label-guideline example images (§15, deviation 8);
  - export and the `ygg` CLI;
  - voice captions (the first Phase 2 item), the attachment type, and the remaining geometry, temporal and relation types;
  - OCR, the pixel mask tool, HEIC;
  - multi-reader consensus;
  - all non-MVP modalities.

## 15. Deviations from the specification

| # | Spec | Decision | Reason |
| --- | --- | --- | --- |
| 1 | §15: contracts in their own `yggdrasil-specs` repository | Kept in `specs/`; at G1 the user chose not to extract them yet | A single repository is simpler for a solo build; extraction is a mechanical step |
| 2 | §8, §9: re-share after a reset happens automatically | Automatic only for signed invites of never-seen keys; key changes need explicit admin confirmation with safety codes | Otherwise a malicious server could fake a reset and receive the project key |
| 3 | §8: each data key is random and sealed to the project public key | Member-written objects derive per-object keys from the epoch secret; processor-written objects keep random sealed keys | One HPKE open per row makes the encrypted index far too slow; still one key per object, still re-sealable per job |
| 4 | §6 example: `"encoding": "nifti+zstd"` | `nifti+gzip` | `.nii.gz` is what processors read and write |
| 5 | §18: reference processor is nnU-Net segmentation | TotalSegmentator (nnU-Net-based) | Ships its weights and runs on CPU for testing |
| 6 | §16: request form on the landing page | Public SPA route linked from the landing page | Keeps OTP verification and cookies same-origin |
| 7 | §18 MVP type list | Adds number (with unit) | Clinical forms, which are MVP, need numeric fields |
| 8 | §5 ingest pipeline: generate thumbnails; §11, §12: example images in label guidelines | Deferred to Phase 2 | Thumbnails need one more asset role and add an upload per series; example images are not patient data, yet every asset belongs to a patient's series. Worklists and guideline cards work without them |
| 9 | §6: multi-reader tasks keep one annotation per reader | Geometry tasks keep one annotation per shape, any number per reader; completion counts readers | Contracts v1 give a geometry body one label and a selector one geometry, so a reader's several landmarks or lesions are several annotations, each reviewed and versioned on its own |

## 16. Honest limits (documented to users)

- **Visible metadata:** sizes, counts, timing, modality types, task progress and the other plaintext fields of spec §4 are visible to the operator.
- **Site scoping** is enforced by the server only. Every member of a project holds its key.
- **Removed members** may keep keys or data they cached before removal.
- **A malicious operator** could ship altered JavaScript. Mitigations come in WP-36 (SRI, reproducible builds, signed releases) and later.
- **First contact** with a member's key is trust-on-first-use. Safety codes let people verify it out of band.
- **A trusted device** unlocks the keys for anyone who can use that browser profile and its session. Locking it only clears the keys from memory; use "Remove this device" (or never trust shared computers) to stop that.
