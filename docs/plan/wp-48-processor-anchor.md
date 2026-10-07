# WP-48 · Processor trust I: trust anchor, bound grants, access confirmation

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-B)
- **Depends on:** WP-46, WP-47
- **Spec:** §8 (processor access), §10; `specs/ygg1/README.md` v1.1 (§6.1, §14.2); `specs/processor/api-v1.md`; `docs/architecture.md` §4.6, §12
- **Findings:** H2 and unconfirmed item 2 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

A processor trusts only the project its admin registered it for, so an operator who forges the log at first contact can neither read its outputs nor feed it grants; and the access mode an admin signs is the one in the descriptor the admin holds.

## Inputs from earlier WPs

- **H2 (high), verified with the SDK's real code.** When a newly registered processor first syncs, a malicious operator serves a forged log (its own genesis and admin; a `processor` record with the processor's public keys, entry ID, descriptor hash and access, all known to the server; its own epoch key):
  - `sdk/python-processor/src/yggdrasil_processor/trust.py:109-113`: with no pin, the log is replayed without a root;
  - `runner.py:621-628`: the pin is saved after `check_context`;
  - `runner.py:271-278`: grants open with the processor's own X25519 key, independently of any log;
  - `apps/web/src/crypto/processors.ts` (`grantKeys`): grant `info` binds neither project nor log.
  The processor seals every output key and log line to the forged `pk_e`; the server opens them and re-seals each key to the real `pk_e`, so members see valid outputs. The processor pins the forged root for good. Unlike members, processors have no safety-code check; `sdk/python-processor/docker/Dockerfile` declares `VOLUME /state` and the documented `docker run --rm` has no `-v`, so the pin is lost on every restart.
- **Unconfirmed 2.** `apps/web/src/processors/api.ts:178-187` signs `access` from the server's copy of the descriptor: a server that flips `per-job` to `full-project` would get the epoch key wrapped to the processor unless the UI shows and confirms the access mode.
- **Threat-model limit 11:** members see the server's copy of the descriptor; only the processor checks it against the signed hash.
- **WP-46:** bound grant purposes (the root in `info`), the anchor rule in §14.2, both libraries.

## Scope

- **Anchor:** the registration dialog (`apps/web/src/processors/RegisterDialog.tsx`) shows the project's root hash as the processor's setup value (copy button; `YGG_PROCESSOR_ROOT=…`). The SDK requires `--root` / `YGG_PROCESSOR_ROOT` and refuses a log whose root differs; `--tofu` is an explicit opt-in that logs a warning. A pinned root that differs from the configured one is a hard error.
- **Bound grants:** the web worker grants with the bound purpose (`grantKeys`), and full-project wraps to processors use the bound purpose if WP-46 chose it; the SDK opens only bound grants.
- **State volume:** the Docker template and SDK README run with a named volume for `/state`; the runner refuses to start without a writable state directory unless `--root` is given (the anchor makes losing the pin harmless).
- **Access confirmation:** the admin's client takes the entry, access mode and descriptor hash from the descriptor bytes the admin selected locally, compares them with the server's copy and refuses a mismatch; full-project access needs an explicit confirmation that names the consequence (the epoch key goes to the processor; every member sees a badge).
- **Members' view (limit 11):** members' apps hash the served descriptor and compare it with the signed `descriptorSha256` before showing it; a mismatch is shown as an alert.
- **Docs:** SDK README, the processor guide on the docs site, arch §4.6 and §12.

## Out of scope

Output signatures and grant scope (WP-49). Threat-model text (WP-50).

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- SDK test porting the review's PoC (`FakeApi` serving a forged log at first contact): with `--root` set to the real root the runner refuses the forged log; a real member's grant does not open under the forged context (bound to the root); without `--root` and without `--tofu` the runner refuses to start; with `--tofu` it runs and warns. Before the fix: the forged log is accepted and the grant opens.
- Web test: a registration whose server-side descriptor says `full-project` while the local file says `per-job` is refused before anything is signed; a full-project registration cannot proceed without the confirmation.
- Web test: a member's view of a processor whose served descriptor does not match the signed hash shows the alert.
- E2E: `processors.spec.ts` and the golden path pass with the root passed to `ygg-processor run`.
- The SDK suite passes on Python 3.10–3.14 (`uv run --isolated … pytest sdk/python-processor/tests`); `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **SDK** (`sdk/python-processor`):
  - `trust.sync_log(project, entries, pin, *, root=None, tofu=False)`: refuses without `root` unless `tofu`; a log whose genesis hash is not `root` is refused before replay ("not the configured root"); a pin whose root differs from `root` is a hard error ("pins root"), never re-pinned; `tofu` without a pin logs a "trust on first use" warning. `trust.parse_root(hex)`.
  - `Runner(…, root=None, tofu=False)`: `refresh()` refuses without an anchor, and refuses without a writable state directory unless `root` is given (then the pin is simply not kept). Grants (inputs and job parameters) open only as `bound-object-key-grant` under the verified root (`_Run.open_grant`, failures are `TrustError`s that fail the job); full-project wraps open with `open_epoch_chain(…, root=state.root)`. Inputs of member-only kinds (patient, study, series) with a `mode` must be `derived` (`check_key_mode`, the WP-47 follow-up).
  - CLI: `--root` / `YGG_PROCESSOR_ROOT` (64 hex digits) and `--tofu` / `YGG_PROCESSOR_TOFU=1` on `check` and `run`; neither (or both) is a configuration error (exit 2).
  - Docker template and TotalSegmentator README pass `YGG_PROCESSOR_ROOT` and keep the named `/state` volume.
- **Web** (`apps/web/src`):
  - Worker: `grantKeys(x25519, root, …)` and `sealParameters(x25519, root, …)` seal with `bound-object-key-grant`; `wrapsFor` wraps a new epoch to members with `epoch-key` and to full-project processors with `bound-epoch-key` (first epoch, member and processor removals); `wrapForProcessor` binds too. `LogStatus.processors` lists the signed registrations (`SignedProcessor`: id, entry, access, descriptor hash, active).
  - `processors/descriptor.ts`: `registrationProblems` (entry problems plus `confirm-full-project`), `checkServedDescriptor(served, signed)` (`verified` / `unverified` / `mismatch`), `canonicalJson`, `ProcessorTrustError` (codes `registration-refused`, `confirmation-required`, `served-mismatch`, `descriptor-unverified`; `errors.ts` maps them).
  - `processors/api.ts`: `register({ entry, tasks, descriptor, keys, confirmedFullProject })` checks before signing, sends `descriptorBytes`, and checks the server's copy of the new registration before sharing the epoch key; `descriptorCheckQuery(projectId, processor)` (KEYED; re-reads the log once when the registration is not in it yet); `verifiedDescriptor`; `runJob` takes inputs from the verified descriptor only.
  - UI: the register dialog shows the project root (`RootField`, `data-guide="processor-root"`) and a confirmation checkbox for full-project access (`register-confirm-full`); `TokenNotice` copies `YGG_PROCESSOR_ROOT` with the ID and token (also after "New token"); the Processors page shows `processor-descriptor-alert` on a mismatch (error) or a registration without bytes (warning).
- **Contract and API:** `registration-request-v1` gains optional `descriptorBytes` (base64, ≤ 64 KiB; fixtures `valid/with-descriptor-bytes.json`, `invalid/descriptor-bytes-not-base64.json`; changelog). The API checks SHA-256 against the record (422 `record-rejected`) and that the bytes parse to `descriptor` (422 `descriptor-invalid`, pointer `/body/descriptorBytes`), stores them (migration `0017`, `processors.descriptor_bytes`, spec §4 updated) and serves them as `ProjectProcessor.descriptorBytes`.
- **Dev and tests:** `scripts/processor.ts register` sends the bytes, binds grants and wraps, and prints `root`; E2E `FreshProject.root()`; `processors.spec.ts` and the golden path read the root from the dialog and pass `YGG_PROCESSOR_ROOT`; the full-project test checks the submit stays disabled until the confirmation.
- **Docs:** arch §4.6 (anchor, access from the admin's file, members' check), §4.8, §12 (SDK trust, registration, UI); SDK README; docs site `processor-sdk.mdx`.

**Regression tests first (run on the unfixed code)**

- The review's PoC (forged `FakeApi` for the same project and processor, the real member's jobs and grants) against the old runner: the forged log was pinned ("first contact … pinned its root"), the real grant opened and the job **succeeded** with outputs sealed to the operator's epoch key. Now `test_runner.py::test_a_forged_log_at_first_contact`: refused with the real root before any claim; no anchor → refuses to start (no call made); `--tofu` → runs, warns, and the job fails because the grant "does not open under this project's root". Also `test_a_full_project_wrap_opens_only_under_its_root`, `test_the_pinned_root_must_be_the_configured_one`, `test_the_state_directory`, `test_member_rows_with_a_sealed_key_are_refused`, `test_cli.py::test_the_trust_anchor_is_required`.
- `apps/web/src/crypto/processors.test.ts` on the old worker: 3 of 6 failed (`authentication-failed`: grants, parameters and full-project wraps were not bound to the root), including the new rotation case.
- `apps/web/src/processors/trust.test.tsx` (registration refused before `signLogRecord`, confirmation required, `checkServedDescriptor` cases, the member's alert) was written with the new API: the old `register()` took `entryId` and signed whatever the file said (only the dialog's disabled button stood between a flipped entry and a signature), and there was no served-descriptor check to run it against.
- `apps/api/tests/test_processors.py::test_descriptor_bytes` and the anchored cases in `test_processor_sdk.py` cover the new server field and the real-API runs.

**Verification** (this session)

- `make check`: green (pytest 1062 passed, 6 skipped; web 327; specs 317; the other suites).
- `uv run --isolated --no-project --python 3.1x --with "./sdk/python-processor[volumes]" --with pytest pytest sdk/python-processor/tests`: 398 passed, 1 skipped on each of 3.10, 3.11, 3.12, 3.13 and 3.14.
- `uv run pytest apps/api/tests/test_processor_sdk.py`: 6 passed (the SDK against the real API with bound grants and the root).
- `make e2e` on a fresh `ygg_e2e`: 67 passed, 2 skipped (opt-in), including `processors.spec.ts` (the root read from the dialog equals the genesis hash and is passed to `ygg-processor run`; no descriptor alert; the full-project submit stays disabled until the confirmation) and the golden path (`YGG_PROCESSOR_ROOT` from the dialog). A first run on the old, persistent `ygg_e2e` failed one test with a 429 on Ada's code request: WP-44's `otp_requests_per_email_total` (20 an hour from all networks) was not lifted for the suite, so `e2e/env.ts` now sets `YGG_OTP_REQUESTS_PER_EMAIL_TOTAL` too; that failure left Ada's shapes behind, which broke a viewer test on reruns until the database was recreated.

**Deviations**

- Members' check needs the exact bytes, which the server did not keep (it stored parsed JSONB): the registration request gained an optional `descriptorBytes` (additive, `specs-v1.1.0`) and the API stores and serves them. Registrations without bytes are shown as unverifiable and cannot run.
- Beyond the WP's list: `runJob` (manual and on-upload) reads inputs from the verified descriptor, since a server that widened its copy would otherwise be granted more keys; and the SDK checks key modes of member-only inputs (WP-47 follow-up).
- The unconfirmed item 2 was already not reproducible on `main` (the access was taken from the local file); the remaining gap was the server's manifest entry and its copy of the registration, both closed above.
- The SDK wires only the root anchor; the admin-key anchor (`replay_log(anchor_signer=)`) is not exposed on the CLI.

**Follow-ups**

- WP-49: output signatures (`sign_output` with `state.root`), the API's `signature` fields, and grant scope.
- Existing processors registered before WP-48 have no `descriptorBytes`: they show the "cannot be checked" warning and their jobs are refused; register them again (dev databases, the play worktree, which this session did not touch). Every processor run now needs `--root` (or `--tofu`).
- Badges and the jobs list still name processors from the server's copy (display only).
- `apps/api/tests/test_processors.py` still seals its (never opened) grants with `object-key-grant`; the server does not check purposes.

**Gotchas**

- `Runner` in tests: `tests/test_runner.py::runner()` defaults to `root=fake.root`; pass `root=None` or `tofu=True` to test the other paths. `FakeApi.root` is the genesis hash; `FakeApi` grants and wraps are bound to it.
- A test that builds a `ygg-processor` config must pass a root (`args(root=…)`), or `ConfigError` ("root is missing").
- The member log route returns entries with `record` at the top level (not under `signed`), unlike the processor API's log.
- `descriptorCheckQuery` keys on the served bytes; the processors list refetch after a registration gives the new row a fresh check.
