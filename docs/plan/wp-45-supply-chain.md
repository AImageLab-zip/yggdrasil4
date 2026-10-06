# WP-45 · Supply chain, containers and SRI

- **Status:** done-with-followups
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

**What exists** (decisions in `docs/architecture.md` §13 and §17)

- **Workflows (L16):** every `uses:` is pinned by commit SHA with its release in a comment; the gitleaks image is pinned by digest; every workflow has top-level `permissions: contents: read` (`release.yml`'s publish and release jobs widen their own). `scripts/check-workflows.ts` (test `scripts/check-workflows.test.ts`) fails on an action not pinned by a 40-hex SHA, a SHA without a `# vX.Y.Z` comment, an unpinned `docker://` or registry image, a missing top-level `permissions`, or top-level write permissions. It runs in `make lint` and in the `security` workflow's new `workflows` job, beside actionlint 1.7.12 (with shellcheck) from a digest-pinned image. The release notes and the install guide pin the signer: `cosign verify --certificate-identity https://github.com/<repo>/.github/workflows/release.yml@refs/tags/<tag>` and `gh attestation verify --cert-identity` with the same identity.
- **SRI (L8):** our code loads no `.wasm` from the page; the five codecs are fetched by the DICOM loader inside its decode worker, and no worker (crypto, decode, labelmap, volume) can carry integrity. `apps/web/scripts/sums.ts` (test `sums.test.ts`) checks the `SHA256SUMS` the web image writes with coreutils: every `.js` and `.wasm` of the build listed with its SHA-256, every `/assets/*.wasm` a script names present. `web.Dockerfile` runs it, so the image build (the `deploy` workflow, `make smoke`, releases) fails otherwise. `sri.ts`'s header, the threat model §4 ("Injected code") and limit 2, arch §17 and the install guide say exactly what SRI covers.
- **Containers (L17), `deploy/compose.yml`:** every service has `cap_drop: [ALL]` and nothing added, `no-new-privileges`, `read_only: true` with tmpfs where needed. Postgres runs as `999:999` (its entrypoint then needs no capability; `/var/run/postgresql` is a tmpfs owned by 999). Caddy runs as uid 10002 (`USER` in `web.Dockerfile`, which also chowns `/data` and `/config` and removes the base image's file capability from `/usr/bin/caddy`), binding 80/443 through `sysctls: net.ipv4.ip_unprivileged_port_start: 0`. Garage runs as `0:10003` without capabilities.
- **Secrets as files:** `deploy/init-env.sh [env] [secrets-dir]` writes `deploy/.env` and `deploy/secrets/` (mode 700; files 644: `postgres_password`, `auth_pepper`, `s3_secret_access_key`, `garage_rpc_secret`, `garage_admin_token`, and empty `smtp_password`, `metrics_token`). Compose mounts them as file secrets (`YGG_SECRETS_DIR`, default `./secrets`), each service only those it uses. The API reads `YGG_<NAME>_FILE` for the settings in `SECRET_FILE_SETTINGS` (`settings.py`, custom source `_SecretFiles`; both variable and file set is an error; an empty file is unset); new settings `database_password` (joined into `database_dsn`, which `create_pool`, `ygg-admin migrate` and the Alembic env use), `garage_admin_url`, `garage_admin_token`. Postgres uses `POSTGRES_PASSWORD_FILE`, Garage `GARAGE_RPC_SECRET_FILE` and `GARAGE_ADMIN_TOKEN_FILE` (with `allow_world_readable_secrets`, since the files are 644). The S3 access key ID stays in `.env` (every presigned URL shows it).
- **Garage:** `--single-node` only. `migrate` provisions the key and bucket (`ygg_api/garage.py`, `GarageAdmin.provision`: GetKeyInfo/ImportKey, GetBucketInfo/CreateBucket, AllowBucketKey read+write+owner; refuses an existing key with another secret) over the admin API on a Unix socket in the `garage-admin` volume, which only `migrate` mounts (read-only); Garage makes that socket mode 0220, hence group 10003 for Garage and `group_add` for `migrate`. RPC binds 127.0.0.1:3901. `metrics_require_token = true` with no token: Garage's `/metrics` are off.
- **Caddy:** `admin off`, `skip_install_trust` (read-only root), and a health site on `http://127.0.0.1:2080` for the container's health check.
- **Smoke (`deploy/smoke.sh`):** `check_hardening` after `up`: no secret value (from the secrets directory or the old variables) in `docker inspect`'s environment, command or arguments of caddy, api, worker, migrate, postgres and garage; read-only roots, `CapDrop` `["ALL"]`, no `CapAdd`, `no-new-privileges`; Caddy's PID 1 not uid 0; from Caddy's container, Garage's 3900 reachable (control), 3901 and 3903 not, and nothing on 127.0.0.1:2019. Then `migrate` runs a second time (idempotent provisioning).
- **Opt-in tests:** `apps/api/tests/test_garage.py` runs against a Garage you start (`YGG_TEST_GARAGE_ADMIN_URL`, docstring); skipped otherwise.
- **Docs:** install guide (what runs, configure, backups read the S3 secret from its file, SRI, verifying releases), `.env.example`, arch §13/§17, threat model, `CLAUDE.md` (invariant and the production line).

**Unconfirmed item 11, what was found**

- Garage v2.4.1 with the old `garage.prod.toml` (admin on `[::]:3903`, no `metrics_token`): `GET /metrics` from another container on the same network answered **200** with the metrics, no token (source: `metrics_token.is_some() || metrics_require_token` decides). With `metrics_require_token = true`: 403 without a token and 403 with the admin token.
- Caddy 2.11 (base image): `GET http://127.0.0.1:2019/config/` inside the container returned the live configuration (so `POST /load` would replace it); not reachable from another container. Now `admin off`; the smoke checks nothing listens on 2019.

**Regression checks, and what they did on the unfixed code**

- `check_hardening` on the stack as it was (images from this branch, `compose.yml` of `main`): 23 failures: the API, worker and migrate showed the database password, the pepper and the S3 secret key in `docker inspect`; Postgres its password; Garage its RPC secret, admin token and the S3 secret key; Caddy, Postgres and Garage had writable roots, Postgres and Garage kept capabilities, Caddy added `CAP_NET_BIND_SERVICE` and ran as uid 0; Garage's 3901 and 3903 were reachable from Caddy's network; Caddy's admin API listened on 2019. After the change: none.
- `scripts/check-workflows.ts`: the `security` run on the branch's first commit (30bad3b, the check without the fixes) failed its `workflows` job with 49 problems (7 workflows without top-level permissions, every tag-pinned action, the gitleaks tag); the run on the next commit (c6d5bc1) passed.
- `sums.ts` on a real build: with the `.wasm` lines removed from `SHA256SUMS`, it reported the five codecs; with the full list it passed (79 files).

**Verification** (all run in this session)

- `make check`: green (pytest 921 passed, 6 skipped, the 3 opt-in Garage tests among them; web 318 Vitest tests; scripts 11; landing build and link check, 411 links, none broken). `make gen`: no drift.
- `make smoke` (`deploy/smoke.sh`, images built from this branch): hardening checks pass, the second `migrate` passes, the client-address probe passes, **18 Playwright specs passed**.
- actionlint 1.7.12: 0 errors in 9 workflows; `node scripts/check-workflows.ts`: 9 workflows pass.
- `test_garage.py` against a scratch Garage v2.4.1: 3 passed (key and bucket left deleted).
- The web image run as in Compose but on ports 80/443 (read-only, no capabilities, `no-new-privileges`, the sysctl): Caddy listens on 80, 443 and 127.0.0.1:2080, uid 10002, `CapEff` 0, nothing on 2019.
- Not run here: `make e2e` locally (the PR's `e2e` workflow runs it); a real release (`release.yml`'s pinned actions and the new verification commands run on the first tag).

**Deviations and decisions**

- **No `CAP_NET_BIND_SERVICE` for Caddy:** the WP asked for it, but Docker gives a non-root process no ambient capabilities and `no-new-privileges` ignores file capabilities (checked: with `ip_unprivileged_port_start=1024` the bind fails even with the capability added), and with every capability dropped the base image's file-capable binary cannot even be executed ("Operation not permitted"). The container's own sysctl lets it bind 80 and 443 with no capability at all, which is stricter.
- **No `integrity` on the codec fetches:** they happen inside the loader's decode worker, which itself cannot be integrity-checked, so a hash there would prove nothing; the loader also offers only a URL hook. Documented instead, with the build check. (The review's fix lists this as optional.)
- **Garage's admin API on a Unix socket**, not on an internal network: stricter than the WP's wording; nothing else needs it. Its bucket and key moved from `--default-bucket` (which needs the S3 secret in Garage's environment, with no `_FILE` variant in v2.4.1) to `migrate`.
- **Secret files are mode 644 in a 700 directory:** Compose bind-mounts file secrets with the host's owner and mode (uid/gid/mode are not supported, and other secret kinds are refused for read-only services), and the services read them as 10001, 999 and root-without-capabilities.
- **`sigstore/cosign-installer@v4` named no ref** (the action has no `v4` tag), so `release.yml` would have failed at signing; it is now v4.1.2.

**Follow-ups**

- **Instances started before this WP** (none released yet): move the secrets from `deploy/.env` into `deploy/secrets/` (same values, file names above), and give the Caddy volumes to uid 10002 once, for example `docker compose -f deploy/compose.yml run --rm --no-deps --user 0 --cap-add CHOWN --entrypoint chown caddy -R 10002:10002 /data /config`. Postgres's data is already uid 999's, and Garage keeps its key and bucket (the provisioning finds them). Say so in the first release's notes if anyone ran the WP-36 stack.
- Updating an action: resolve the new release's commit (`gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`) and change the SHA and its comment together; Dependabot or Renovate could do this (not set up).
- `test_garage.py` is opt-in; the smoke suite is what runs the provisioning in CI.
- `compose.dev.yml` and the smoke-only services (Mailpit, the client probe) are not hardened (development and tests only).
- WP-76 (external S3): with another S3 service, leave `YGG_GARAGE_ADMIN_URL` unset; image digests and arm64 stay WP-76.

**Gotchas**

- Compose refuses `environment:`-sourced secrets for `read_only` services ("`file` is the sole supported option").
- Garage's admin socket is 0220 whatever the config says (`run_server(…, Some(0o220))`), so the client needs Garage's group.
- Garage refuses a world-readable secret file unless `allow_world_readable_secrets`.
- Caddy's `caddy fmt` wants no blank line between the header comment and the global block (already so on `main`).
