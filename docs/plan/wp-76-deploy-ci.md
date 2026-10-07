# WP-76 · Deployment and CI: external S3, arm64, digests, restore drill, Deno

- **Status:** todo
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

*Written by the session that executes this WP.*
