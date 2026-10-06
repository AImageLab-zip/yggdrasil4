# WP-37 · MVP hardening and G2 package

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** all Phase 1 WPs
- **Spec:** §8 (external cryptography review as a release gate), §12 (WCAG 2.2 AA), §18 (gate G2)

## Goal

Prove the MVP end to end, close the gaps, and prepare the package for the external cryptography review. Real patient data stays out until that review passes.

## Inputs from earlier WPs

- Every WP's handoff notes, especially open follow-ups and honest limits (`docs/architecture.md` §16).
- Known items to settle or document: `PUT /v1/me/keys` has no version check, so two tabs changing slots at once can lose one change (WP-08); `log.append` replays the whole log on every append (WP-09); every data write locks the project row (WP-11).

## Scope

- **Golden-path Playwright E2E:**
  - request → approve → wizard → invite;
  - upload DICOM → annotate a classification, a box and a labelmap;
  - processor proposal → accept.
- **Accessibility:** axe on every route; a keyboard-only pass of the golden path.
- **Authorization sweep:** every endpoint × every role, generated from the OpenAPI document.
- **Security checklist:** headers, rate limits, cookie flags, the Origin check, input size limits, dependency audit (pnpm and uv), secrets scan.
- **Performance pass:** upload and view a large CT series; index scale.
- **Crypto-review package** (`docs/security/`):
  - the frozen YGG1 spec;
  - a threat model including the honest limits;
  - a code map;
  - instructions for running the test vectors.
- **README:** update the status.

## Out of scope

The review itself (G2 is external) and Phase 2 features.

## Acceptance

- Everything is green in CI.
- The user has reviewed the package before it goes to reviewers.

## Handoff notes

**What exists**

- **Crypto-review package** (`docs/security/`): `README.md` (what we ask, contents, the revision to review and how to archive it, how to run everything), `threat-model.md` (assets, adversaries, trust boundaries, protections by adversary, 13 honest limits, the WP-37 changes, ten questions for the reviewers), `code-map.md` (each YGG1 section in TypeScript and Python, the browser's crypto worker, the server's checks, the SDK), `test-vectors.md` (every vector file, the commands for both languages, the live interop check, regeneration). The frozen spec stays `specs/ygg1/README.md`; the package lists what changed since `specs-v1.0.0` (additive only).
- **Golden-path E2E** (`apps/web/e2e/golden-path.spec.ts`): the public request form → a superadmin approves → the requester sets up keys and the wizard (imported manifest with a patient classification, a series box, two labelmap tasks and a per-job processor entry; a site; declarations; epoch 1) → invites a second admin who joins (the project becomes active) → publishes version 1 → uploads a DICOM CT through the real ingest → classifies the patient, draws a box (two clicks), paints a labelmap, submits both sections → registers the threshold processor from its descriptor and keys, runs it from the workspace, runs `ygg-processor run --once`, accepts the proposal. It ends by listing the annotations' plaintext columns through the API and asserts no Blob/File/object URL of plaintext, no CSP violation, no console error or failed request other than the expected ones.
- **Accessibility** (`apps/web/e2e/a11y-routes.spec.ts`): axe (WCAG 2.2 A/AA, light and dark) on every route of `src/router.tsx` with real content (signed-out pages and the 404, every member page, every console page); a test fails when the router gains a path the sweep does not list. A keyboard-only pass: sign in, unlock, open the project and the workspace, take the queue's item, answer with the arrow keys, submit, all by Tab, typing and Enter.
- **Two-click boxes** (`packages/cornerstone/src/ShapeOverlay.tsx`): a click with the box tool armed starts a box whose opposite corner the next click sets, the single-pointer alternative to dragging that WCAG 2.5.7 asks for; the workspace tour says so (`guide.task.box`).
- **Authorization sweep** (`apps/api/tests/test_authz_sweep.py`): `GATES` is the reviewed gate of all 115 OpenAPI operations; each is called by 13 kinds of caller (anonymous; a foreign bearer token; an outsider; admin; annotator with and without every flag; viewer with and without export; invited, awaiting-key and removed members; superadmin with and without a passkey session) and must be refused as its gate refuses (401, 403, or 404 "No such project" for non-members) or get past it. A second test sends every unsafe operation with a foreign and with no `Origin`, the admin's cookies attached. It found no authorization gap.
- **HTTP hardening** (`apps/api/src/ygg_api/hardening.py`): bodies above `YGG_MAX_REQUEST_BYTES` (16 MiB) get 413 `content-too-large` (from `Content-Length`, or while a chunked body streams); every answer gets `Cache-Control: no-store` (unless set) and `X-Content-Type-Options: nosniff`. Tests: `test_hardening.py`.
- **Key slot changes are compare-and-swap**: `PUT /v1/me/keys` takes an optional `previous` (`updatedAt` of the keys the change was made from); a mismatch is 409 `keys-changed`. The web app sends it from the bundle it read (`crypto/keys.ts`), and `errors.keysChanged` explains it. This closes the WP-08 known item.
- **Signed-log replay cache** (`projects/log.py`): the replayed state per project is kept per process (LRU of 512) and used only while the record at its head is still stored with the same hash; an append replays only newer records. This closes the WP-09 known item.
- **Retention** (`apps/api/src/ygg_api/instance/retention.py`, daily `instance.retention_sweep`): `YGG_TOMBSTONE_RETENTION_DAYS` deletes tombstoned annotations (revisions cascade), purged assets, series, studies and patients that nothing refers to; lists refuse an `updatedSince` older than the horizon (one day inside the period) with 410 `sync-expired`, and the web index starts over (`syncIndex`, `ProjectIndex.clear`). `YGG_PROJECT_REQUEST_RETENTION_DAYS` deletes approved and declined requests, audited `project-request.purge` in the instance chain. **Both are unset by default** (kept for good, as before). Compose passes both; `.env.example` and the install guide document them. Tests: `test_retention.py`.
- **Supply chain** (workflow `security`, `.gitleaks.toml`, `.gitleaksignore`): gitleaks v8.28 over the whole history on every PR and push (after allowlisting test vectors, contract fixtures and the dev-only credentials, and four reviewed false positives: no leaks); `pnpm audit` and `uv audit` weekly and when a lockfile changes. `pnpm-workspace.yaml` overrides adm-zip (→ 0.6.1), fflate (→ 0.7.5) and uuid (→ 11.1.1), transitive dependencies of dcmjs, vtk.js and the DICOM image loader whose advisories our code paths do not reach; it ignores GHSA-rj75-hqrm-r3gf (postcss-selector-parser, build-time only, in the landing site), with the reasons written there. `uv audit` finds nothing.
- **Performance checks** (opt-in, `YGG_PERF=1`): `apps/api/tests/test_perf.py` and `apps/web/e2e/perf.spec.ts` (measured results below).
- **E2E timeouts**: `playwright.config.ts` doubles the defaults (60 s per test, 10 s per expectation), the WP-33 follow-up on specs close to the limit under load.
- **OpenTelemetry** (decision, architecture §7): through the Prometheus endpoint (an OpenTelemetry Collector's `prometheus` receiver scrapes `/metrics`), with no OTel SDK in the API before the review. Native OTLP export and tracing are later work.
- **README** status: MVP complete, awaiting G2. **CLAUDE.md**: the perf command and the invariant that new API operations and web routes must be listed in the two sweeps.

**Commands:** `YGG_PERF=1 uv run pytest apps/api/tests/test_perf.py -s`; `YGG_PERF=1 pnpm --filter @yggdrasil/web exec playwright test e2e/perf.spec.ts --retries 0` (`YGG_PERF_SLICES`, `YGG_PERF_SIZE`).

**Verification** (all run in this session)

- `make check` green: lint, typecheck (mypy: 138 files), every Vitest suite (web 301, crypto 181, specs 308, …), the message catalog, the landing build and link check (406 links, none broken), pytest **810 passed, 2 skipped** (the opt-in benchmark, and a byte-by-byte vector check the SDK runs only on small vectors).
- `make gen`: no drift after the last change.
- Full E2E suite as CI runs it (`CI=1 playwright test --retries 0`, 11 workers on this machine): **60 passed, 2 skipped** (the opt-in performance spec and the landing screenshot). An earlier full run failed two specs: one from this WP's new box wording (fixed), and the console's deletion toast, which can expire while a loaded machine navigates (the spec now checks the toast first); both pass since.
- `golden-path.spec.ts` alone: passed three times (about 45 s each); `a11y-routes.spec.ts`: 6 passed (every route in both themes, no violation; the keyboard pass).
- `test_authz_sweep.py`: 3 passed: 115 operations × 13 callers and 2 × the unsafe operations without the web `Origin`, with no gap found (the one failure on the way was a test fixture's slot-less stand-in bundle).
- Crypto: `pnpm --filter @yggdrasil/crypto test` 181 passed; the Python vector, RFC 9180, key and stream tests 208 passed; `YGG_REQUIRE_INTEROP=1` interop 1 passed; `pnpm --filter @yggdrasil/crypto gen` reproduces `specs/ygg1/vectors` exactly.
- Security checklist: gitleaks v8.28 over 253 commits, no leaks after the allowlist; `pnpm audit`: none left (one ignored with its reason); `uv audit`: no known vulnerabilities in 80 packages; actionlint on `security.yml`: clean. Headers, cookie flags, CSP and SRI are covered by the WP-36 smoke suite (`deploy/smoke.sh`), which the `deploy` workflow runs on this PR; it was not rerun locally.
- **Performance** (this machine, dev services local): 100,000 patients listed through the API in pages of 1,000 in **3.0 s** (about 34,000 rows/s; the same with `updatedSince`), on an index scan of `ix_patients_project_id_updated_at_id` without a sort. A **512² × 300 CT (150 MiB of DICOM)**: generated 1.0 s, scanned 2.4 s, reviewed 1.4 s, de-identified, encrypted and uploaded in **12.5 s** (12 MiB/s), and the MPR view fully loaded **9.1 s** after opening the workspace. Client-side index decryption stays as WP-19 measured (100k rows in about 1 s).
- Not run: the G2 review (external), anything on real infrastructure, the release workflow.

**Deviations and decisions**

- **Retention defaults are off.** How long deleted rows and handled requests are kept is a data-policy choice for the operator (and the hosted service's terms); the mechanism is in place, the periods are the user's decision.
- **OpenTelemetry through the Prometheus endpoint** instead of an OTel SDK in the API (above): it meets spec §13's "exposed through OpenTelemetry" without new dependencies in the reviewed code.
- **The authorization sweep checks gates, not every business rule**: operations whose handler decides from the body or the row (asset completion and deletion, annotation status) are swept at their first gate; `test_data.py` and `test_annotations.py` cover the rest. Validation runs before handler-level checks, so a non-member gets 422 rather than 404 for a malformed body to those routes (no data is revealed).
- **The keyboard pass covers the form tasks**, not drawing: points, boxes and polygons need a pointer (boxes now without dragging), and labelmaps a pointer by nature.
- **The golden path signs in to the API from Node once at the end**, as the requester, to read the annotations' plaintext statuses; everything before is the UI.

**Follow-ups**

- **For the user (G2):** review `docs/security/` (the WP's second acceptance item), choose the reviewers, tag the reviewed commit (for example `git tag -s g2-review-1`) and send the archive (`docs/security/README.md` gives the commands); track each finding to a fix or a documented limit, then mark G2 passed in `docs/plan/README.md`.
- **For the user (policy):** choose retention periods for tombstones and handled requests (or keep everything) for the hosted instance; write the terms of use (spec §18 open item), which they belong in.
- Still open from earlier WPs, not hardening: alert recovery for a project whose log alert blocks it in a browser (WP-14); key-change history in the UI (WP-14b); region-level tasks (WP-26–28); 2D labelmaps; NIfTI/NRRD series geometry for processors (WP-31); external S3 instead of Garage, arm64 images, Helm (WP-36).
- Native OpenTelemetry (OTLP export, traces) if an operator needs more than the Collector's Prometheus receiver.
- Moving a shape still needs a drag (WCAG 2.5.7 is met for drawing; editing has no single-pointer alternative other than deleting and drawing again).

**Gotchas**

- FastAPI 0.142 includes routers lazily (`_IncludedRouter`): `app.routes` no longer lists the API's routes. Introspect `original_router.routes`, or go through `app.openapi()` as the sweep does.
- An `Annotated[..., Depends(...)]` parameter cannot have a default; the list routes now take `updated_since: UpdatedSince` before their defaulted parameters.
- `ANALYZE` inside an uncommitted transaction leaves no statistics: commit it, or the planner sorts 100,000 rows it thinks are two.
- gitleaks reports paths relative to the scanned root in `git` mode and absolute in `dir` mode; the allowlist regexes accept both.
