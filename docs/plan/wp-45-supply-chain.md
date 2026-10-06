# WP-45 · Supply chain, containers and SRI

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-A)
- **Depends on:** WP-38 (Caddyfile)
- **Spec:** §16 (deployment); `docs/architecture.md` §13, §17
- **Findings:** L8, L16, L17 and unconfirmed item 11 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

What CI builds and releases is pinned and least-privileged, the production containers run with the least they need, and the documentation says exactly what Subresource Integrity covers.

## Inputs from earlier WPs

- **L8, verified by building the app.** `apps/web/scripts/sri.ts` adds integrity to the page's scripts and modules, not to workers, their dynamic imports or the `.wasm` codecs, the crypto worker included. `docs/security/threat-model.md` §4 says "every script and module the page loads carries Subresource Integrity", which is false for workers.
- **L16 (read only):**
  - GitHub Actions are pinned by tag, not by commit SHA, including in `release.yml`'s publish job, which holds `contents: write`, `packages: write` and `id-token: write`;
  - the documented cosign check uses `--certificate-identity-regexp '^…/repo/'`, which accepts any workflow on any ref;
  - the gitleaks image is pinned by tag;
  - `ci-*.yml` and `dco.yml` have no top-level `permissions`.
- **L17 (read only), `deploy/compose.yml`:** garage and postgres have no `cap_drop` or `read_only`; caddy runs as uid 0 with a writable root; secrets are plain environment variables, visible in `docker inspect`; the Garage admin port 3903 is on the proxy network (token-protected).
- **Unconfirmed 11:** inside the containers, Garage v2.4.1's admin `/metrics` without a `metrics_token`, and Caddy's admin API on 127.0.0.1:2019.
- `deploy/smoke.sh` (WP-36) runs the production stack with self-signed TLS; the `deploy` workflow runs it on PRs that touch `deploy/`.

## Scope

- **SRI (L8):** fetch the `.wasm` codecs our code loads with `integrity` (for example `WebAssembly.instantiateStreaming(fetch(url, { integrity }))`) where the loader allows it; for workers, which cannot carry integrity, state the limit precisely in the threat model and arch §17, and point to `SHA256SUMS` and the reproducible web build as the check. A build test asserts that every JS and WASM file in the output is listed in `SHA256SUMS`.
- **CI (L16):** pin every `uses:` by commit SHA (with the tag in a comment), pin the gitleaks image by digest, add top-level `permissions: contents: read` to every workflow and widen per job only where needed, and pin the documented cosign identity to `.github/workflows/release.yml@refs/tags/v*`. Add a check (script run in CI, next to actionlint) that fails on an unpinned action or a workflow without top-level permissions.
- **Containers (L17):** `cap_drop: [ALL]` (adding back only what each service needs), `read_only: true` with explicit tmpfs and volumes, `no-new-privileges`; Caddy as a non-root user with `CAP_NET_BIND_SERVICE`; secrets through files (`*_FILE` settings in the API and the init scripts, or Compose secrets); the Garage admin API on an internal network only.
- **Unconfirmed 11:** set Garage's `metrics_token` (or disable its admin metrics), and disable Caddy's admin API (`admin off`) unless reload needs it; record what was found.

## Out of scope

Native OpenTelemetry. arm64 images and image digests (WP-76).

## Acceptance

- The workflow check fails on a branch commit with a tag-pinned action or a workflow without top-level permissions (show it once in the PR), and passes on the result.
- `make smoke` passes with the hardened compose file; the smoke suite asserts that `docker inspect` of the API, Postgres and Garage shows no secret values in their environment, that Caddy's process is not root, that root filesystems are read-only, and that Garage's admin port is not reachable from the proxy network.
- The web build test (every output JS/WASM file listed in `SHA256SUMS`) passes; the threat model's SRI sentence matches what the build does.
- `make check` and actionlint are green; the `deploy` and `security` workflows pass on the PR.

## Handoff notes

*Written by the session that executes this WP.*
