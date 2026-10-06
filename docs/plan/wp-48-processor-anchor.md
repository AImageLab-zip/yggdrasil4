# WP-48 · Processor trust I: trust anchor, bound grants, access confirmation

- **Status:** todo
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

*Written by the session that executes this WP.*
