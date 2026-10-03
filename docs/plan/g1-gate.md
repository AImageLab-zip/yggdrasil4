# G1 · Gate: specs v1 frozen, Phase 1 re-plan

- **Status:** done
- **Phase:** gate between Phase 0 and Phase 1
- **Depends on:** WP-01, WP-02, WP-03, WP-11, WP-12 (ideally all of Phase 0)
- **Spec:** §4–§11, §18

## Goal

Freeze the public contracts at v1 and re-validate the Phase 1 plan against what Phase 0 actually produced. This is a **planning-only session**: no feature code. Small contract fixes go in their own PRs.

## Checklist

1. Re-read spec §4–§11 against `specs/` and `specs/ygg1/README.md`. Fix gaps, or record them as follow-ups on the right Phase 1 WP.
2. Confirm that both vector suites (TS and Python) and the fixture parity tests run in CI and pass.
3. Read the handoff notes of WP-00 to WP-12. Fold the decisions that emerged into `docs/architecture.md`.
4. Rewrite the Phase 1 WP files (WP-13 to WP-37) where needed: scope, dependencies, acceptance. Each must still fit one session; split any that do not and update the status table.
5. After merge, tag `specs-v1.0.0` (`git tag -s` is not required; a lightweight tag is fine) and push the tag. From then on, breaking contract changes need a v2 schema.
6. Ask the user whether to extract `specs/` into a public `yggdrasil-specs` repository. Never publish anything without explicit approval.

## Acceptance

- A merged PR with the updated plan and architecture files, and the `specs-v1.0.0` tag pushed.

## Handoff notes

**Contract fixes** (PR #14, merged before the freeze; each would have been breaking afterwards)

- Job parameters are a `GrantedPayload` (`common/v1`): a `job-parameters` small object under a random key, with that key HPKE-sealed to the processor (`object-key-grant`). A raw HPKE seal of the JSON broke the 80-byte sealed-key rule of specs/ygg1 §6.
- Processor output uploads name the annotation `target` they belong to; results may reference only assets requested for their target.
- `Epoch` has `maximum: 4294967295` (YGG1 `u32be`, the WP-02 follow-up).
- Modality descriptors list `hangingProtocols`; manifest rule 3 covers `hangingProtocol`.
- specs/ygg1 registers the small-object types `job-parameters` and `job-log`.

**Checklist results**

1. **Spec §4–§11 against `specs/`:** fixed the gaps above. Recorded as Phase 1 work:
   - the plaintext of `enc_meta` had no schema although uploaders, the index, viewers and processors all read it: WP-19 adds `specs/data/entity-meta-v1` (a minor release) and updates the seed;
   - the de-identification receipt format: WP-17 adds `specs/deid/receipt-v1` and server validation;
   - assets referenced by annotations (labelmaps, processor outputs) had no home in the data model: decided as *derived assets* (`docs/architecture.md` §8), built by WP-25 and WP-29b;
   - the anonymization declaration and unrecoverability acknowledgement (spec §7, §8) had nowhere to be recorded: WP-15 records them as audit events.
2. **Vector suites in CI:** confirmed on `main` (ff4d8c2, then c3a0eff): `web` runs the specs and crypto Vitest suites (fixtures, YGG1 and RFC 9180 vectors) and the `make gen` drift check; `api` runs `uv run pytest` including `specs/tests` and the SDK on 3.14; `sdk` runs the SDK on Python 3.10–3.14 and the live TS↔Python `interop` job. All green.
3. **Architecture:** folded in the Phase 0 decisions not yet recorded (object-key KDF and one key per object, endpoints pairing records with wraps and rotations, project lifecycle and pending members, the worker never calling the API, the superadmin OTP restriction, `ApiModel` and enum columns, the processor `Origin` exemption, `enc_meta` rules, test isolation), plus the G1 decisions: plaintext manifest text by default, JSON plugin descriptors read by the API, derived assets, 2D decoding without Blobs, and deviation 8 (thumbnails and guideline example images deferred).
4. **Phase 1 re-plan:** every WP file now has an *Inputs from earlier WPs* section with the handoff facts and follow-ups it inherits.
   - **Splits** (each half fits one session; `b` suffixes keep references valid): 13 → 13 (contracts, catalog, validators) + 13b (classification and value plugins, `FieldRenderer`); 14 → 14 (projects, log verification, epoch keys) + 14b (members, re-share); 16 → 16 (structure, modalities, tasks) + 16b (edits after publishing); 29 → 29 (registration, jobs, leases) + 29b (logs, uploads, results); 32 → 32 (usage, actions, crypto-shredding) + 32b (requests, users); 33 → 33 (console) + 33b (request form, inbox, users).
   - **Dependency fixes:** WP-19 needs WP-14 (epoch keys live in the worker since WP-14); WP-16b needs WP-19 and WP-25 (the label orphan check decrypts annotations); WP-21 needs WP-19 instead of WP-16; WP-23 no longer waits for WP-22 (the seed has data); WP-28 needs WP-21 (upload client); WP-30 needs WP-19 (input metadata); WP-31 needs WP-16 (wizard step 6); WP-32b needs only WP-05 and WP-10; WP-33b needs WP-15.
   - **Moves:** the worklist from WP-19 to WP-20; the hanging-protocol API from WP-20 to WP-24; Ajv standalone validators from WP-36 to WP-13 (runtime validation enters the app there, and the strict CSP must hold from the start); client-side manifest rules to WP-15; the tombstone purge to WP-32.
   - **Deferred to Phase 2** (`later-phases.md`): thumbnails and guideline example images; annotation migration for blocked manifest edits.
5. **Tag:** `specs-v1.0.0` is pushed after this PR merges (lightweight tag on the merge commit).
6. **Extraction:** the user chose not to extract `specs/` into a public `yggdrasil-specs` repository for now (`docs/architecture.md` §15, deviation 1).

**Decisions**

- **Label names** (spec §18 open question, asked at G1): plaintext by default, with a project-level opt-in to encrypt names and guideline texts (WP-16). Spec §18 records it.

**Gotchas for Phase 1**

- The planned minor additions (`deid/receipt-v1`, `data/entity-meta-v1`) are new files; tag `specs-v1.1.0` (and so on) when they land, and note them in the `specs/README.md` changelog.
- `make seed` writes ad hoc `enc_meta` until WP-19 changes it; WP-23 relies on the seed using the new schema.
