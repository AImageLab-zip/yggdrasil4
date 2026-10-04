# WP-17 · De-identification I: DICOM (PS3.15 Annex E)

- **Status:** done-with-followups
- **Phase:** 1 — MVP *(may run any time; it only needs WP-01)*
- **Depends on:** WP-01
- **Spec:** §4 (series de-identification receipt), §7 (metadata de-identification, the TypeScript-core decision, server limits)

## Goal

`packages/deid` (`@yggdrasil/deid`): DICOM de-identification that follows the Basic Application Confidentiality Profile and the options chosen at project creation. It runs unchanged in a Web Worker and in Deno.

## Inputs from earlier WPs

- Profile and option IDs used by the templates and descriptors: `ps3.15-basic`, `retain-long-modified-dates`, `retain-patient-chars`, `clean-descriptors` (WP-01; WP-13 owns the catalog labels).
- Series rows store `deid_receipt` as plaintext JSONB of at most 16 KiB; its format was left to this WP (WP-11). Spec §4 lists it as "profile, options, tool versions".
- The UID mapping key is the project secret `deid-uid` (`GET/PUT …/secrets/{name}`, a `project-secret` small object; the seed creates one) (WP-11).
- `scripts/seed/synthetic.ts` writes DICOM Part 10 files (`ctSeries`), usable as test input (WP-11, WP-12).

## Scope

- **Rule generator:**
  - a script downloads a **pinned** edition of the standard's `part15.xml`, recording its URL, edition and SHA-256;
  - it generates `rules.generated.ts`: tag and keyword → action code, plus the option columns.
  - The generated file is committed and covered by `make gen`.
- **Engine** over dcmjs datasets:
  - action codes D, Z, X, K, C, U and their composite forms;
  - recursion into sequences;
  - all private tags removed.
- **Options:**
  - Retain Longitudinal Temporal Information with Modified Dates, using a per-patient date shift returned to the caller (WP-21 stores it encrypted with the patient);
  - Retain Patient Characteristics;
  - Clean Descriptors;
  - the others from the profile, as the manifest selects them.
- **UID remapping:** `2.25.` + the decimal value of the first 128 bits of HMAC-SHA256(project UID secret, original UID). Re-uploads therefore map to the same new UIDs.
- **BurnedInAnnotation** is reported as a risk flag.
- **Receipt contract:** a new schema `specs/deid/receipt-v1` (profile ID and version, options, tool name and version, standard edition, risk flags), shared with WP-18. It is an addition to specs v1 (a minor release, `specs/README.md` changelog). The API validates `deidReceipt` against it on series create and update.
- **Conformance suite:**
  - a synthetic dataset populates every Annex E attribute, and the test asserts the expected action per tag;
  - deterministic UID mapping across runs;
  - a property test: no listed attribute keeps its original value unless an enabled option retains it.

## Out of scope

- NIfTI, NRRD and image formats (WP-18).
- The upload UI (WP-21, WP-22).
- OCR and the pixel mask tool (Phase 2).

## Design notes

- dcmjs is used to parse only; its built-in anonymizer is not used (spec §7).
- No DOM APIs, so the same code runs in a worker and in Deno (for the future CLI).
- The date shift is identifying-adjacent: it turns shifted dates back into real ones. Return it separately from the dataset so WP-19 and WP-21 can decide where it is stored.

## Acceptance

- The conformance and property tests are green, and `make gen` is drift-free.
- Receipt fixtures pass in both fixture suites; the API refuses an invalid receipt.
- `make check` is green.

## Handoff notes

**What exists**

- **`packages/deid`** (`@yggdrasil/deid` 1.0.0, depends on dcmjs 0.52.0 and `@yggdrasil/specs`; no DOM APIs, WebCrypto only):
  - `scripts/gen-rules.ts` (`make gen`): downloads DICOM **2026c** `part15.xml` and `part06.xml` (URLs and SHA-256 pinned in the script) into the gitignored `.cache/`, checks the digests, parses Table E.1-1 (asserting its 15 column headers and every action code) and the PS3.6 registries 6-1, 7-1 and 8-1, and writes `src/generated/rules.ts`: `STANDARD` (edition and sources), `OPTION_COLUMNS` and `RULES` (656 rows: tag, keyword, VR, Basic action, option actions; `x` marks repeating-group digits, `private` stands for odd groups). CI caches `.cache/` (`actions/cache`, keyed on the script).
  - `src/dicom.ts`: `deidentify(dicomDict, settings)` and `deidentifyPart10(bytes, settings)`; `actionFor(rule, options)`, `ruleFor(tag)`, `PROFILE`, `SUPPORTED_OPTIONS`. Settings: `profile`, `options`, `uidKey`, optional `dateShiftDays` and `pseudonym`. Results: the new dataset (or bytes), `dateShiftDays`, `riskFlags` (`burned-in-annotation`, `recognizable-visual-features` from (0028,0301) and (0028,0302)), and `changes` (`{ path, keyword, action }` per changed attribute, for the review screen). It writes Patient Identity Removed `YES`, De-identification Method, the CID 7050 method code sequence (codes checked against PS3.16 2026c) and Longitudinal Temporal Information Modified (`MODIFIED`/`REMOVED`); it rebuilds the file meta (SOP class, remapped instance UID, transfer syntax, deflated written inflated, this library's implementation UID) and drops group lengths.
  - `src/uid.ts`: `importUidKey(secret)` (≥32 bytes, the `deid-uid` project secret) and `remapUid(key, uid)`.
  - `src/dates.ts`: whole-day shifts of DA and DT (time and offset kept, year/month precision kept); `randomDateShift()` is 1–3652 days back.
  - `src/receipt.ts`: `dicomReceipt(options, riskFlags)` and `PROFILE_VERSION` (1); `src/tool.ts`: `TOOL` from `package.json`.
  - `src/dcmjs.d.ts`: types for the part of dcmjs used (dcmjs ships none), referenced from `dicom.ts` so Deno's checker sees them too.
  - **Deno** (2.9.7, checked after the merge): `deno check src/index.ts` passes, and `deidentifyPart10` on the same synthetic CT file gives byte-identical output (same SHA-256) under Deno and Node. Deno resolves `dcmjs` and workspace packages from `node_modules`; run it from `packages/deid` with `--allow-read --allow-env`. CI does not run Deno.
  - Tests (65): `conformance.test.ts` (every listed attribute at the top level and inside an unlisted sequence item, under no option, each option and all, plus spot checks against the standard); `property.test.ts` (fast-check: no listed attribute keeps its value unless an enabled option retains or cleans it; private attributes never survive); `uid.test.ts` (known answers from Node's HMAC, determinism, padding); `dates.test.ts`; `dicom.test.ts` (seed CT series: consistent UIDs, identical bytes on re-upload, pixels kept, encapsulated frames kept, date shift returned and reused, descriptor scrubbing, sequences, UN elements of implicit VR files, risk flags, input untouched, errors); `receipt.test.ts`; `catalog.test.ts` (the catalogs offer only implemented options).
- **`specs/deid/receipt-v1`** (`urn:ygg:schema:deid:receipt:1`, type `DeidReceipt`): `profile { id, version }`, `options`, `tool { name, version }`, optional `standard { name: "DICOM", edition }`, `riskFlags`. 3 valid and 11 invalid fixtures, run by both suites. `specs/README.md` lists it (table and Unreleased changelog).
- **API:** `Receipt` in `data/routes.py` validates `deidReceipt` against the schema (after the 16 KiB check) on series create and update; failures are 422 `validation` at `/body/deidReceipt`. `contracts.DEID_RECEIPT`. Test `test_series_receipt_validation`.
- **Catalogs:** `plugins/modality-{volume,image2d}` offer `retain-device-id` and `retain-institution-id` too; the shifted-dates description now says times of day are kept.
- **Seed:** its series carry a valid receipt with profile `synthetic` (the data has nothing to remove).

**Decisions and deviations**

- The generated file is `src/generated/rules.ts` (not `rules.generated.ts`), so Biome skips it like `specs/src/generated/`.
- Resolution rules, C semantics and the supported options are recorded in `docs/architecture.md` §3 (De-identification). In short: K beats C; composites take their last code (D or Z; conformant without IOD tables); C shifts dates by whole days and keeps times, scrubs words of removed values from text (person-name parts from 2 characters, other words from 3, replaced by `X`), walks sequences, and falls back to the Basic action for binary values.
- Dummy values: `ANONYMIZED` for text and names, `19000101`, `19000101000000`, `000000`, `000Y`, 0, two zero bytes; D on a UID remaps it.
- The receipt's `profile.version` is the implementation's version of the profile (bump `PROFILE_VERSION` when the output changes for the same input, options and edition); `standard.edition` names the tables. Risk flags are an open, kebab-case list so WP-18 can add flags without a schema change.
- `pseudonym` (optional) fills Patient's Name and Patient ID, which Annex E allows (Z and Z/D permit a dummy value).
- An attribute of a listed SQ read as UN (an implicit VR file with a tag dcmjs does not know) cannot be walked and is removed.

**Follow-ups**

- **WP-18:** add the NIfTI/NRRD and image profiles to this package; build their receipts with the same schema (no `standard`); add modality-based risk flags (ultrasound, secondary capture) next to the two attribute flags.
- **WP-21:** decrypt the `deid-uid` secret and `importUidKey` it once per project; call `deidentifyPart10` per file with the manifest entry's profile and options and the patient's pseudonym; store the first file's `dateShiftDays` encrypted with the patient and pass it for the patient's later files; send `dicomReceipt(options, union of riskFlags)` as `deidReceipt`. Run it in a worker: dcmjs parsing is synchronous.
- **WP-22:** show `changes` and `riskFlags` on the review screen.
- **Later options:** Retain Safe Private (Table E.3.10-1), Clean Structured Content, Clean Graphics.

**Gotchas**

- dcmjs keeps each element's `_rawValue` and writes it back while `Value` still matches it: never edit a read element in place; build new element objects (the engine does).
- Vitest's `toEqual` treats any two `ArrayBuffer`s as equal: compare their bytes.
- dcmjs reads PN values as `{ Alphabetic, … }` objects, DS and IS as numbers, unknown tags of implicit VR files as UN with one `ArrayBuffer`, and rewrites Specific Character Set to UTF-8.
- `make gen` needs network access once per machine (13 MB from dicom.nema.org); after that it reads `.cache/`.
