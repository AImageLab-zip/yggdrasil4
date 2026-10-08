# WP-65 · Processor UI and reference processors

- **Status:** done-with-followups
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

**What exists**

- **API** (`processors/job_routes.py` `list_jobs`): `status` takes one or more states (`?status=queued&status=running`), `createdFrom` (inclusive) and `createdTo` (exclusive), both ISO times with a zone (a naive one is 422 `validation`, pointer `/query/createdFrom`), beside `processor`, `after` (the `next` cursor) and `limit`; filters AND together and page with the cursor. Not a contract change (member job listings are the project API's). Test: `test_processors.py::test_job_list_paging_and_filters`.
- **Jobs list** (`processors/JobsPanel.tsx`, `api.ts` `jobsQuery(projectId, filters, pageSize)` is now an infinite query, `JOB_PAGE` = 25, polled while a loaded job is open): filters for status (any, "Open (not ended)" = the four open states, or one), processor, and "Created from/until" (local calendar days, `type="date"` fields), "Clear the filters", "Show older jobs" (`jobs-older`). Targets are named from the decrypted project index (`processors/targets.ts` `targetParts`: pseudonym › study label/timepoint/date or "Study N" › series description or modality; two shown, then "and N more"; "A series not in your worklist" when the index lacks it). Anchors: `jobs-filters`, `jobs-filter-{status,processor,from,to,clear}`, `jobs-list`, `jobs-older`, `job-targets`, `job-target` (`data-target`), `job-target-patient`; the processors tour gained a `jobs-filters` step.
- **Kept descriptors** (`processors/keptDescriptors.ts`): the wizard's "Add from a descriptor file" keeps the file's exact bytes and SHA-256 in the encrypted draft store under `keptDescriptorsId(projectId)` (mask `0x3c`; Basics uses `0xb5`, the export form `0x5e`), at most 32 per project; `keptDescriptorsQuery` (KEYED) re-parses and re-hashes each and drops one that does not match. The register dialog offers the kept file for the chosen entry (`keptFor`: the entry it was added as, else any kept file that fits the entry) with `register-kept` ("…kept encrypted on this device (SHA-256 …)"); choosing or editing another file replaces it; a successful registration forgets it.
- **Proposal names** (`processors/names.tsx`): `OpenedPayload.signer` / `OpenedAnnotation.signer` (the registration whose output signature verified, returned by the worker's `VerifyOutput`); `ProcessorNamesProvider` (wrapping the task panel's body) holds the verified descriptors (`descriptorCheckQuery`) by registration; `useProposerName()` gives "{descriptor name} {version}" (version from the provenance), else the old "Processor {entry} {version}" (`processorLabel` moved here from `ReviewSection.tsx`). Used by `Proposals.tsx`, `ReviewSection.tsx` and `LabelmapTaskField.tsx`.
- **Run dialog** (WP-49's wording follow-up): "The job receives 1 series and 33 assets." names only the kinds received (`intl.formatList`), "The job receives no inputs." otherwise.
- **E2E without the dev path:** `FreshProject.propose` / `proposeAnswer` create a job as a member's client does (`createJob(seriesId, parameters?)`: the series' and its complete source assets' keys granted with `bound-object-key-grant` under the root, parameters sealed) and run `uv run ygg-processor run e2e_proposals:propose --once` with the suite's test processor `apps/web/e2e/processor/e2e_proposals.py` (a plan file at `YGG_E2E_PLAN`: outputs with payloads, `$asset` for the uploaded asset's ID; in mypy's file list). `registerProcessor(entry, descriptor, outputs?, file?)` keeps the token and the entry's output bindings (read from the current manifest) and returns the registration ID; `processorSettings(keysFile)` writes an SDK keys file (`ygg-processor keygen`'s format from the Node identity). `helpers.ts` `run()` spawns without blocking the event loop. `ygg-admin dev-processor-result` (`admin.ProcessorResult`, `write_processor_result`, its test and the `CLAUDE.md` line) is gone.
- **TotalSegmentator** (`sdk/python-processor/examples/totalsegmentator/`): the task follows from the descriptor ID (`TASKS`: `ygg.totalsegmentator` → `total`, `ygg.totalsegmentator.craniofacial` → `craniofacial_structures`; `fast` and `roi_subset` only for `total`); new `descriptor-craniofacial.json`; the Dockerfile's default `TASKS` adds `craniofacial_structures`. Opt-in E2E `apps/web/e2e/totalsegmentator.spec.ts` (`YGG_TOTALSEG_CT`, …; README "Check on a real CT").
- **Docs:** architecture §12 (jobs list, kept descriptors, proposal names, TotalSegmentator tasks) and the labelmap proposals line (§11); the example README, SDK README and docs site; `CLAUDE.md` (the opt-in TotalSegmentator command; the dev-processor-result line removed).

**Verification** (this session)

- `make check`: green (pytest 1289 passed, 7 skipped; Vitest web 419; the other suites).
- API: `test_job_list_paging_and_filters` (pages of 2 through 6 jobs, processor, one and several states, filters with the cursor, the creation window's bounds, naive times and unknown states refused).
- E2E (`CI=1 playwright test … --retries 0`): `jobs.spec.ts` (27 jobs from Node on two patients; 25 shown, "Show older jobs" shows 27, the newest named "JOB-002 › Study 1 › ct", no series ID on the page; Cancelled → 3; Open → 24 without older; processor → 25 with older; Clear; a creation date from tomorrow → "No job matches the filters."; today..today → 25; axe twice); `processors.spec.ts` wizard test (the entry added from the file, version 2 published, the register dialog shows the kept file's SHA-256 prefix and its exact text without a file chooser, registered with keys only; the on-upload job run by the SDK; its proposal's author reads "Threshold segmentation 1.0.0"); `labelmap.spec.ts`, `labelmap-2d.spec.ts`, `proposals-3d.spec.ts`, `region-tasks.spec.ts`, `processors.spec.ts`, `golden-path.spec.ts` pass with proposals written by the SDK and named after their descriptors. Full `make e2e` on a fresh `ygg_e2e`: 132 passed, 3 skipped (opt-in), 1 failed: `projects.spec.ts` "guides: first-run offers…" (a workspace tour step on `seed-demo` missing its task text), which passed when rerun alone (`-g "guides: first-run"`); it touches nothing this WP changed, so it is recorded as an order-dependent flake.
- `git grep dev-processor-result -- ':!docs/plan'` finds nothing; the remaining hits are the historical WP records in `docs/plan/` (this file included), which this WP does not rewrite.
- **TotalSegmentator** (no GPU on this machine; 22 cores, 30 GB):
  - `docker build -f sdk/python-processor/examples/totalsegmentator/Dockerfile -t ygg-totalseg:wp65 .` (default `TASKS`, `total` included): 6.6 GB, about 4 minutes.
  - Data: `ToothFairy3S_0048_0000.nii.gz` of ToothFairy 3 (public maxillofacial CBCT, de-identified, CC BY-SA 4.0, a local copy; nothing was downloaded), 370 × 311 × 171 at 0.3 mm.
  - `YGG_TOTALSEG_CT=…/ToothFairy3S_0048_0000.nii.gz YGG_TOTALSEG_IMAGE=ygg-totalseg:wp65 YGG_TOTALSEG_DESCRIPTOR=descriptor-craniofacial.json CI=1 pnpm exec playwright test e2e/totalsegmentator.spec.ts --retries 0`: passed; the job ran in 75–77 s on the CPU and found mandible, teeth_lower, teeth_upper, skull and head (voxel counts identical to a direct `TotalSegmentator -ta craniofacial_structures` run on the file); the mask lies on the anatomy in the MPR viewer (screenshot checked); the proposal, named "TotalSegmentator craniofacial structures 1.0.0", was shown and accepted in the workspace.
  - The same with `descriptor.json` (`total`, `{"fast": false, "device": "cpu"}`, labels skull, brain, spinal_cord, vertebrae_C1–C3): passed in 57 s; skull (3,249,401 voxels) and a spurious 500-voxel "brain"; accepted in the workspace.

**Deviations**

- **The real CT is a CBCT** (ToothFairy 3) rather than a TCIA or MSD body CT: it was public data already on the machine, so no dataset had to be downloaded in this session. `total` suits it poorly (above); the second descriptor is therefore TotalSegmentator's `craniofacial_structures` task (an ROI of the head, free of licence) rather than MR, which the WP left open.
- **`git grep dev-processor-result` is clean outside `docs/plan/`**: the WP records of WP-28 to WP-49 (and this file's own scope) name the command, and history is not rewritten.
- `registerProcessor` reads the entry's output bindings from the current manifest, so `propose` maps a task to its output by the manifest, as the server does.
- Clearing the jobs filters returns to the cached unfiltered pages (27 rows, not a fresh first page), which TanStack Query keeps per filter set.

**Follow-ups**

- **TotalSegmentator on a body CT and on a GPU:** run `e2e/totalsegmentator.spec.ts` with `descriptor.json` on a public abdominal CT (an MSD Task03/Task09 or TCIA case; needs a download, owner's call) and with a CUDA image (`--build-arg TORCH_INDEX=…/cu126`, `YGG_TOTALSEG_GPU=1`) on a machine with a GPU; record both in the example's README.
- The image logs a Matplotlib warning (`/.config` not writable for user 10001); `ENV MPLCONFIGDIR=/tmp/matplotlib` would silence it.
- Jobs list filters live in page state (not in the URL or a device draft); a deep link to a filtered list would need search params.
- From WP-49, still open: the SDK does not verify output signatures of processor-written inputs (an additive `signature` on lease objects).

**Gotchas**

- `spawnSync` in E2E code blocks Node's event loop, so keep-alive sockets the API closed meanwhile go unnoticed and the next request fails with "other side closed": use `helpers.ts` `run()` for anything that takes seconds.
- A processor's result referencing an asset needs the asset uploaded for the result's own target (an image for a 2D mask), not its series (`invalid-output` otherwise).
- In the TotalSegmentator check, the labelmap proposal's Show needs the volume's geometry: wait for it to be enabled, and press again until `aria-pressed` holds.
