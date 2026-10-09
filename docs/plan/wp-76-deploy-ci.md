# WP-76 · Deployment and CI: external S3, arm64, digests, restore drill, Deno

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: deployment and CI)
- **Depends on:** WP-45 (hardened compose and workflows); after WP-54g (the last export WP)
- **Spec:** §16 (self-hosting, backups); `docs/architecture.md` §8, §13, §17

## Goal

Self-hosters can use an external S3 service and arm64 machines, releases can be checked bit for bit, the restore drill proves a member can read restored data, and CI covers the Deno build of the de-identification library.

## Inputs from earlier WPs

- WP-36: external S3 instead of Garage is not a tested setting (multi-node Garage is documented by reference only); bit-identical image digests are not verified (the web app's files are); images are linux/amd64 only; the restore drill never had a member open restored data in the browser.
- WP-17, 18: Deno does not run in CI for `@yggdrasil/deid`; it was checked by hand, and the Phase 2 `ygg` CLI depends on it.
- WP-38, 39: the S3 host's headers and signed uploads; the S3 host must not sit under the RP ID. WP-45: pinned actions, hardened containers.
- WP-54c, 54e (export, `docs/architecture.md` §18): the `exports/` prefix of the bucket (owner decision on WP-54c: no second bucket), its own prefix-filtered abort and expiration rules, the optional `export-worker` service and the image `yggdrasil-export-worker`. `exports/` holds plaintext archives and must stay out of backups and replication.

## Scope

- **External S3:** a documented setting set (endpoint, region, path style, CORS and the response headers WP-38 adds through the proxy or the provider) and a CI job that runs the storage tests against a second S3 implementation available as a container (for example MinIO or SeaweedFS), with any provider differences recorded.
- **External S3 and export:** the setting set covers the `exports/` prefix and its prefix-filtered lifecycle rules on the second implementation; the restore drill checks that a restored instance has no export archives (the backup excluded them) and that export rows whose archives are missing show as purged, not as downloadable.
- **arm64:** multi-arch images (`linux/amd64`, `linux/arm64`) in `release.yml`, the export worker's image included, with the smoke suite run on arm64 at least once (emulated if no runner).
- **Digests:** build the images twice from the same commit in CI and compare digests (or the layer contents where timestamps differ), documenting what is reproducible.
- **Restore drill:** extend the drill (`deploy/`) so that after restoring a backup, a Playwright run signs in as a member, unlocks, and opens an image and an annotation.
- **Deno:** a CI job runs `deno check` and the `@yggdrasil/deid` tests under Deno.

## Out of scope

Helm (Phase 3). Choosing a real hosting provider (the owner's action).

## Acceptance

- The new CI jobs pass on the PR (external S3, Deno, the digest comparison, the arm64 build).
- The restore drill's browser step passes locally and its command is in the install guide.
- `make check` and `make smoke` are green; actionlint passes.

## Handoff notes

**What exists** (decisions in `docs/architecture.md` §8, §13, §17)

- **External S3:** `deploy/compose.yml` takes `YGG_S3_ENDPOINT`, `YGG_S3_REGION` and `YGG_S3_UPSTREAM` (defaults: Garage); `deploy/compose.external-s3.yml` drops Garage (a profile nothing enables), `migrate`'s Garage provisioning and its socket, and puts `migrate` and the export worker on `egress`. Caddy's S3 site moved to `deploy/caddy/s3.caddy`, imported unless `YGG_S3_UPSTREAM=none` (direct mode: browsers reach the provider; `entrypoint.sh` sets `YGG_CADDY_S3`). `.env.example` and the install guide ("External S3") document the setting set, both modes and the provider requirements.
- **Second implementation in CI:** SeaweedFS 4.48 (digest-pinned) in `compose.dev.yml` profile `s3-compat` (dev key `deploy/seaweedfs/s3.json`, bucket by `deploy/seaweedfs/init.sh`); `make test-s3` runs the **whole** API suite against it (job `api/s3-compat`). The `deploy` smoke is a matrix `[garage, seaweedfs]` (`YGG_SMOKE_S3=seaweedfs`: `compose.external-s3.yml` + `compose.smoke-seaweedfs.yml`, Caddy proxying the S3 host to SeaweedFS; hardening checks adapted).
- **Provider differences found and fixed** (arch §8): SeaweedFS and RustFS omit `ChecksumSHA256` from ListParts (export part completion now accepts a missing one, refuses a different one; `exports/archive.py`); SeaweedFS lists a re-uploaded part twice (`Storage.list_parts` keeps the last per number). Before the fixes, 20 API tests failed on SeaweedFS (multipart re-upload, every export build); after, all pass. RustFS (latest, checked by hand only): the storage, upload and export test files pass (73).
- **Exports after a restore:** `exports.sweep.end_lost` (in the sweep): ready `host` exports with a completed part missing from storage become `expired` (audited `export.expire`, no actor), then the sweep purges them, so links answer 410 `link-expired`. `ygg-admin sweep-exports` runs the sweep at once (and `ygg-admin` now loads every model: before, its writes to exports failed on the `processors` foreign key in a process of its own; `test_admin_loads_every_model`). Test `test_a_restore_without_the_archives_ends_ready_exports`.
- **Restore drill:** `deploy/restore-drill.sh` (install guide, "Backups", "Practise it"): smoke-style stack, seed + bundled-worker export, `e2e-prod/restore.spec.ts` phase `before` (a FreshProject with a photo and a series-level text annotation), `pg_dump` + `rclone sync --exclude "exports/**"`, `down --volumes`, fresh `up`, stop api/worker/export-worker, `pg_restore`, `rclone sync` back, `up`; then no object under `exports/`, `sweep-exports` → the export `expired` and purged (`scripts/export.ts status`), its link 410, and phase `after`: the member signs in by email code, unlocks with the recovery code, the photo's pixels and the annotation's text check out. The spec skips outside the drill.
- **Reproducible images:** `deploy/reproducible.sh [image…]` builds twice without cache (OCI export, `rewrite-timestamp`, no attestations, pinned BuildKit `moby/buildkit:v0.33.1` in a builder of its own) and compares manifest digests; `deploy/oci-diff.py` lists differing config fields and files per layer, and (`--arch`) checks that the image and every ELF file in it are for the platform built. Fixes that made all three images reproducible: hash-based `.pyc` (`ARG SOURCE_DATE_EPOCH` in the uv stages), no `uv_cache.json` in the workspace packages' dist-info (and its RECORD line), Caddy's `/etc/shadow` dated by the commit, OCI labels from build arguments in the Dockerfiles (release.yml no longer passes `labels:`). Job `deploy/reproducible` (matrix: the three images × `linux/amd64`, `linux/arm64`).
- **arm64 without emulation:** the three Dockerfiles run programs only in `--platform=$BUILDPLATFORM` stages; the image's own stage only copies. uv installs the target's wheels (`--python-platform <arch>-manylinux_2_40`, always, so native and cross builds agree; the lockfile's newest tag is manylinux_2_39); the web image's account files, de-capped Caddy binary and `/data`/`/config` come from a native stage of the same base image; the environment checks (contracts; the export worker's descriptor and pyarrow) run where target and build platforms match. So `linux/arm64` builds on the self-hosted runners with no QEMU, reproducibly, and the ELF check proves no build-platform binary leaked in. `release.yml` builds `linux/amd64,linux/arm64` that way (BuildKit pinned), runs `ci-arm64.yml` before publishing, and lists each platform's image digest (`<image>.platforms`) and the rebuild command in the notes. `ci-arm64.yml` (dispatch and release only): `make images` with `DOCKER_DEFAULT_PLATFORM=linux/arm64` (architecture checked) and the smoke suite on them under QEMU, on a GitHub-hosted runner (`vars.ARM64_RUNNER` for a native one).
- **Deno:** job `web/deno`: `deno check src/index.ts` and the Vitest suite run by Deno 2.9.7 in `packages/deid`. It found a real difference: Deno's `DecompressionStream` inflates a whole input chunk before yielding, so the gzip bomb tests inflated 64 MiB under Deno; `gunzip` (`packages/deid/src/bytes.ts`) now pulls the input in slices sized to what the limit leaves (1 KiB to 1 MiB), with no measurable cost on Node (200 MiB: 2.06 s before, 2.17 s after) and 0.7 s under Deno.

**Commands:** `make test-s3`, `YGG_SMOKE_S3=seaweedfs deploy/smoke.sh`, `deploy/restore-drill.sh`, `deploy/reproducible.sh [api|web|export-worker]` (`YGG_REPRO_PLATFORM`, `YGG_REPRO_VERSION`, `YGG_SITE_URL`/`YGG_APP_URL`/`YGG_STATUS_URL` for a release), `ygg-admin sweep-exports`.

**Verification** (run in this session)

- `make check`: green (pytest 1316 passed, 8 skipped; every Vitest suite; landing build and link check). `pnpm --filter @yggdrasil/landing a11y`: 11 pages × 3 variants, no violations. actionlint 1.7.12: 0 problems; `scripts/check-workflows.ts`: 11 workflows pass.
- `make test-s3`: 378 passed, 7 skipped (the whole API suite on SeaweedFS).
- `make smoke` (Garage): 20 passed, 1 skipped (the drill spec). `YGG_SMOKE_S3=seaweedfs deploy/smoke.sh`: hardening, probe, both exports with curl, 20 passed.
- `deploy/restore-drill.sh`: passes end to end (67 objects and the dump backed up, none under `exports/`; `lost=1 purged=1`; link 410; both browser phases passed).
- `deploy/reproducible.sh api export-worker web` (linux/amd64): each image's two builds have the same digest (before the fixes: api and export-worker differed in `uv_cache.json` and RECORD).
- Deno: `deno check` passes; Vitest under Deno 189/189 (2 failed before the `gunzip` change).
- `YGG_REPRO_PLATFORM=linux/arm64 deploy/reproducible.sh api export-worker web`: on this machine, which has no QEMU binfmt handler (so any RUN in an arm64 stage would fail), all three build, twice identically, with every ELF file aarch64 (api and export worker 786, web 37).
- After the Dockerfile restructuring: `make smoke` again 20 passed; the drill passed again; the images keep Caddy's user, account files and `/data`/`/config` ownership, no file capability on `/usr/bin/caddy`, `/state` 0700 for uid 10004.
- **Not run:** the smoke suite on arm64 images. The PR's first run of `ci-arm64.yml` on a GitHub-hosted runner was refused before starting ("recent account payments have failed or your spending limit needs to be increased"), and registering QEMU on the self-hosted machine is a host change this session must not make; the workflow is now dispatch- and release-only. Also not run: a real release (multi-arch push, `<image>.platforms`, whether a local rebuild matches the GitHub-built digest).

**Deviations and decisions**

- **SeaweedFS, not MinIO:** MinIO's community images are gone from Docker Hub (and the project is archived); SeaweedFS is Apache-2.0 and maintained. RustFS was tried too (passes the storage and export tests) but is alpha.
- **The whole API suite, not only "the storage tests",** runs against SeaweedFS: it was what found the export and multipart differences.
- **Cross builds instead of emulated builds:** the WP allowed emulation; building without it keeps QEMU off the self-hosted machine, makes the arm64 build a PR check there, and is faster. The arm64 *smoke* still needs an arm64 machine or emulation: `ci-arm64.yml` runs on a GitHub-hosted runner (against the CLAUDE.md rule that CI jobs use `vars.RUNNER`; CLAUDE.md and arch §13 record the exception), from `release.yml` and by hand only.
- **Restored ready exports end as `expired`** (no new status, so no contract, migration or UI change); purged right after, so `purged` is set and the link says its files are deleted.
- **The drill is not a CI job** (the WP asks for it locally and in the guide); it takes about 3 minutes with built images.

**Follow-ups**

- **Owner: the arm64 smoke has never run.** GitHub refused to start a hosted job for this repository (billing: "recent account payments have failed or your spending limit needs to be increased"). Fix the billing, then run the `arm64` workflow by hand (Actions → arm64 → Run workflow) once; or add a native arm64 self-hosted runner and set `vars.ARM64_RUNNER`. The same billing problem would stop `release.yml`, which runs on GitHub-hosted runners (publish, release and now the arm64 smoke).
- **Owner, at the first release:** compare a local `deploy/reproducible.sh` run (with the notes' arguments) against the published `<image>.platforms` digests; a GitHub-built and a local build have not been compared yet.
- Direct-mode external S3 (`YGG_S3_UPSTREAM=none`) is documented, not exercised: no hosted provider was used.
- `deploy/smoke.sh` has pre-existing shellcheck findings (SC2316 `local … export …`, SC2046); not part of this WP.

**Gotchas**

- Bash reads a running script as it goes: editing `smoke.sh`, `restore-drill.sh` or `reproducible.sh` while it runs breaks that run.
- rclone's image runs as root: the drill passes `--user` so its backup files can be cleaned up.
- `ygg-admin` runs outside the app: any command that writes needs every model module imported (now done at the top of `admin.py`).
- SeaweedFS's `weed server` needs `-ip=seaweedfs` when it sits on two networks, so its own servers find each other from both.
