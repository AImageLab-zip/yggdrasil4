# WP-65 · Processor UI and reference processors

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: processors)
- **Depends on:** WP-49; after WP-54g (the last export WP)
- **Spec:** §10, §12; `docs/architecture.md` §12

## Goal

Admins and members can find jobs, recognise what they ran on and whose proposal they see, registration does not ask for the same file twice, the last development-only processor path is gone, and the TotalSegmentator reference processor is checked on a real CT.

## Inputs from earlier WPs

- WP-31: the jobs list (`apps/web/src/processors/JobsPanel.tsx`) shows the newest 100 jobs, without paging or filters; targets show their kind, not the pseudonym or series; the descriptor chosen in the wizard is not remembered for registration (the admin picks the file again); proposals are named "Processor {entry} {version}" rather than by the descriptor's name.
- WP-28, 29b, 30, 31: `uv run ygg-admin dev-processor-result` remains for `apps/web/e2e/labelmap.spec.ts` (and `fresh.ts`); retire it once a processor client can play its part in E2E.
- WP-30: TotalSegmentator (`sdk/python-processor/examples/totalsegmentator/`) was built with `total_fast` and run on the CPU on a synthetic CT only; the GPU image, the default build (`total`) and a real CT were not tried; other tasks (MR, other ROIs) need their own descriptors.
- WP-48: the registration dialog reads the local descriptor; WP-49: signed outputs.

## Scope

- **Jobs list:** server-side paging (cursor) and filters (status, processor, date); targets shown by their decrypted pseudonym and series label.
- **Registration:** the wizard keeps the chosen descriptor in the encrypted draft store, and registration offers it (hash-checked) instead of asking again.
- **Proposal names:** use the descriptor's name and version (from the verified descriptor).
- **E2E without the dev path:** `labelmap.spec.ts` and `fresh.ts` get their processor results from the Python SDK (`ygg-processor run --once` with a test function), and `ygg-admin dev-processor-result` is removed with its tests and the `CLAUDE.md` line.
- **TotalSegmentator:** build the default `total` image; run it on a public CT (for example a TCIA or Medical Segmentation Decathlon case, de-identified, licence noted) on the CPU, and on a GPU if one is available; add a descriptor for one more task (MR or an ROI subset). Record timings and results in the example's README.

## Out of scope

A processor catalog (Phase 3).

## Acceptance

- API tests for the paging and filters; E2E: filter the jobs list by status, page to older jobs, see pseudonyms as targets.
- E2E: register a processor whose descriptor was chosen in the wizard without picking the file again; its proposal carries the descriptor's name.
- `git grep dev-processor-result` finds nothing; `labelmap.spec.ts` passes.
- The TotalSegmentator run is reported in the handoff notes (command, data source, timing, the proposal accepted in the workspace).
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
