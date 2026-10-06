# WP-36 · Production deployment

- **Status:** done-with-followups
- **Phase:** 1 — MVP
- **Depends on:** WP-33, WP-33b, WP-35
- **Spec:** §8 (honest limits: reproducible builds, SRI, signed releases), §15 (packaging), §16 (self-hosted, backups); `docs/architecture.md` §8, §16

## Goal

`docker compose up` on one machine gives a production-grade instance (spec §16), with hardened headers and a documented upgrade path.

## Inputs from earlier WPs

- The API reads `specs/**/*.schema.json` (`contracts.SPECS_DIR`) and the built-in plugin descriptors at runtime: ship both next to the API (WP-09, WP-13).
- Run uvicorn with `--proxy-headers` and trusted `--forwarded-allow-ips`, or rate limits and `ip_prefix` see the proxy's address. Set real `YGG_AUTH_PEPPER`, `YGG_WEBAUTHN_RP_ID`, `YGG_WEB_ORIGINS`, SMTP and S3 settings (WP-05).
- Web builds need `YGG_VERSION`, `YGG_COMMIT` (from a clean checkout) and `YGG_SOURCE_URL`; a fork points the source URL at its own code (AGPL §13) (WP-07).
- CSP: worker scripts need `'wasm-unsafe-eval'` (libsodium, codecs); no `blob:` is needed (WP-12). Validators are Ajv standalone code since WP-13, so no `'unsafe-eval'` either.
- The presigner signs for `YGG_S3_PUBLIC_ENDPOINT_URL`, which must be the browser-reachable S3 host; bucket CORS comes from `ygg-admin storage-bootstrap` (WP-04, WP-11).

## Scope

- **Dockerfiles:**
  - the API and worker image (uv, non-root), including `specs/` and the plugin descriptors;
  - a static build of the web app and the landing site, served by Caddy.
- **`deploy/compose.yml`:** api, worker, postgres, garage and caddy, with healthchecks, volumes, and a migrate step on start.
- **Caddyfile:**
  - automatic TLS;
  - routes for the landing site, the app and the API;
  - a separate S3 hostname for presigned URLs.
- **Security headers:**
  - CSP with `connect-src` for the S3 host and `'wasm-unsafe-eval'`, no `'unsafe-eval'`;
  - `frame-ancestors 'none'`, HSTS and the rest of the usual set;
  - SRI on the built assets.
- **Garage:** a production configuration template.
- **Backups:** `pg_dump` plus bucket replication guidance, stressing that backups are useless without keys.
- **Install guide:** DNS and TLS, SMTP, storage choice, the first superadmin passkey, upgrades.
- **Release workflow:** versioned images on GHCR with published hashes, and notes on reproducible builds.

## Out of scope

The Helm chart (Phase 3) and SSO (Phase 3).

## Acceptance

- A CI job starts the production compose with self-signed TLS and runs a smoke test: sign in, upload one file, view it.
- Header tests pass, and the app runs under the CSP without violations.
- `make check` is green.

## Handoff notes

**What exists** (decisions in `docs/architecture.md` §17)

- **Images** (`deploy/docker/`): `api.Dockerfile` (API, `ygg-worker`, `ygg-admin`; uv, locked, non-root uid 10001; `specs/` and the modality descriptors in the repository layout, checked at build time; `YGG_VERSION` build argument → `/v1/health`) and `web.Dockerfile` (Caddy 2.11 with the web app's build, its `SHA256SUMS` and CSP hash file, and the landing site's build with its inline-script hashes). Base images pinned by digest. `.dockerignore` excludes builds, caches and `deploy/.env`.
- **`deploy/compose.yml`**: `caddy`, `api` (uvicorn `--proxy-headers`, `--forwarded-allow-ips` = `YGG_PROXY_SUBNET`, `YGG_API_WORKERS`), `worker`, `migrate` (one-shot `ygg-admin migrate && ygg-admin storage-bootstrap` before `api` and `worker`), `postgres` (17), `garage` (v2.4.1, `--single-node --default-bucket`: layout, bucket and the API's owner key from `deploy/.env`, no init script). Healthchecks on every long-running service (the worker's is the new `ygg-admin check-worker`: a heartbeat in the last minute). Networks `proxy` (fixed subnet), `egress` (SMTP), `data` (internal). `no-new-privileges`, `cap_drop: ALL`, read-only roots for the API image. `deploy/.env.example` documents every setting; `deploy/init-env.sh` writes `deploy/.env` with fresh secrets and never overwrites one.
- **Caddy** (`deploy/caddy/Caddyfile`, `site.caddy`, `entrypoint.sh`): sites from `YGG_APP_URL`, `YGG_S3_URL` and optional `YGG_SITE_URL`; automatic HTTPS (ACME; Caddy's local CA for `.localhost`/`.internal`), optional `YGG_ACME_EMAIL`, `YGG_HTTP_PORT`/`YGG_HTTPS_PORT`. Security headers: CSP (see architecture §17), HSTS 2 years, nosniff, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, COOP and CORP same-origin, a restrictive `Permissions-Policy`, no `Server`/`Via`. `/assets/*` immutable and 404 when missing; other paths fall back to `index.html` (`no-cache`); `/.well-known/security.txt` on the app host too; `/metrics`, `/docs`, `/openapi.json` are not proxied.
- **SRI** (`apps/web/scripts/sri.ts`, now part of `pnpm --filter @yggdrasil/web build`; test `scripts/sri.test.ts`, included in Vitest): integrity on `index.html`'s scripts, stylesheets and preloads, an import map with the integrity of every `.js` file, `dist/.csp-script-hashes` with the map's CSP hash.
- **Landing CSP** (`apps/landing/scripts/csp-hashes.ts`): the hashes of every inline script of the built site.
- **API changes:** `Settings` ignores empty variables (`env_ignore_empty`); `YGG_VERSION` overrides the package version; `ygg-admin check-worker`; `YGG_PROJECT_REQUESTS` (default true) and the public `GET /v1/instance` (WP-33b follow-up, below). Tests in `test_admin.py` and `test_requests_users.py`.
- **Web change:** `api/instance.ts` (`instanceQuery`); the sign-in page shows "Request a project" only when the instance takes requests; `/request` shows "No project requests here" otherwise (`data-guide="request-closed"`); error `requests-closed`. E2E `requests.spec.ts` covers the closed case with a routed `/v1/instance`.
- **Smoke suite:** `deploy/smoke.sh` (`make smoke`): fresh secrets in a temporary env file, `compose.yml` + `compose.smoke.yml` (Mailpit, API on 127.0.0.1:18025) as project `ygg-smoke`, `https://{app,s3,www}.ygg.localhost:8443`, HTTP 8080, subnet 172.30.37.0/24; builds, `up --wait`, copies Caddy's root CA for Node (`NODE_EXTRA_CA_CERTS`), runs `apps/web/playwright.prod.config.ts` (`e2e-prod/`), prints the logs on failure and tears down (`YGG_SMOKE_KEEP=1` keeps the stack, `YGG_SMOKE_BUILD=0` skips the build). Specs: `headers.spec.ts` (9: headers and CSP of every host, SRI of every file, caching, what is proxied, forged `X-Forwarded-For`, HTTP→HTTPS, S3 CORS, landing), `smoke.spec.ts` (sign in by code, unlock, upload a PNG through the real ingest, view it, pixel values, no CSP violation), `csp.spec.ts` (a JPEG-LS CT through DICOM ingest into the MPR viewer and the task panel, the wizard, a superadmin's passkey and the health page ("All checks pass"), the request form, the landing pages and Pagefind search; each fails on any CSP violation, page or worker). The E2E helpers read `YGG_E2E_WEB_URL`, `YGG_E2E_API_URL`, `YGG_MAILPIT_API` and `YGG_E2E_ADMIN` (`e2e/env.ts`).
- **Workflows:** `.github/workflows/ci-deploy.yml` (`deploy`: the smoke suite on PRs and main, path-filtered; also callable) and `release.yml` (tags `v*`: smoke, then per image GHCR push by digest, provenance attestation, SBOM, `rewrite-timestamp`, keyless cosign signature; a GitHub release with the digests and `web-app-SHA256SUMS`). Both pass actionlint.
- **Install guide** rewritten (`apps/landing/src/content/docs/docs/install.mdx`): requirements, what runs, DNS and TLS, configuration, images (pull by digest or build), start, first superadmin, storage choice, backups (commands below), upgrades, security headers, verifying a release, trying it from source. The "Not released yet" caution is gone; a caution keeps instances to synthetic data until G2.

**Commands:** `make images`, `make smoke`; production: `deploy/init-env.sh`, `docker compose -f deploy/compose.yml up -d --wait`, `docker compose -f deploy/compose.yml exec api ygg-admin create-superadmin <email>`.

**Verification** (all run in this session)

- `deploy/smoke.sh` from scratch: 15 passed (twice, after the last changes to the stack; earlier runs found and fixed the issues listed under gotchas).
- `make check` green: pytest 801 passed, 1 skipped; every Vitest suite (web 300); the message catalog; landing build and link checker (406 links, none broken). `pnpm --filter @yggdrasil/landing a11y`: 9 pages × 3 variants, no violations. `make gen`: no drift.
- `CI=1 playwright test e2e/requests.spec.ts --retries 0`: 5 passed (seed included).
- Reproducibility: two `--no-cache` builds of the web image from the same commit gave identical `app-SHA256SUMS` (125 files) and identical landing builds.
- Drills on the smoke stack: an upgrade (API rebuilt as another version, `up -d --wait`: `migrate` re-ran, data kept, `/v1/health` reported the new version); a backup and restore (`pg_dump` custom format and `rclone sync` of the bucket; projects truncated and objects purged; `pg_restore --clean --if-exists` and `rclone sync` back; same counts, 9 objects, ready, and the smoke spec passed afterwards); forged `X-Forwarded-For` through Caddy was replaced, and requests through Caddy were counted under the client's address, not Caddy's (rate-limit buckets).
- Not run here: the `deploy` and `release` workflows on GitHub (the PR runs `deploy`; `release` runs on the first tag), anything on real DNS, certificates from Let's Encrypt, a real SMTP server.

**Deviations and decisions**

- **Styles allow `'unsafe-inline'`** on the app's CSP: React Aria injects `<style>` elements (with fixed text whose hash would change with the library), and the viewers set style attributes. Scripts stay strict.
- **One web image for app and landing site:** the landing site bakes its URLs in, so operators who serve it rebuild the image; the published image's landing uses the repository variables `YGG_SITE_URL`/`YGG_APP_URL`/`YGG_STATUS_URL`.
- **SRI covers the document's module graph** (entry, preloads, every chunk via the import map). Workers load their own imports without import maps, so their dynamic imports (the DICOM decoder's codec chunks) are not integrity-checked; their entry URLs are hashed names inside checked chunks.
- **Garage creates its own key and bucket** (`--default-bucket`) instead of an init container: its image has no shell, and the flags are idempotent across restarts.
- **The API also joins `egress`:** the console's health page probes SMTP.
- **WP-33b follow-up done here:** `YGG_PROJECT_REQUESTS` and `GET /v1/instance`.

**Follow-ups (need the user or real infrastructure)**

- **Hosting decisions:** the hosting provider and machine, the production host names and DNS, the ACME contact, the SMTP provider and sender, and the off-site backup target (rclone remote) and its schedule. Nothing in the repository names real hosts or credentials.
- **First release:** push a `vX.Y.Z` tag to run `release.yml` for real (GHCR packages, signatures, attestations, the GitHub release), then make the GHCR packages public; set the repository variables `YGG_SITE_URL`, `YGG_APP_URL` (and `YGG_STATUS_URL`) first if the published web image should carry the official landing URLs. Check that `cosign verify` and `gh attestation verify` work as the release notes say.
- **External S3 instead of Garage** needs a Compose override (the API's endpoint and the Caddy S3 site are wired to Garage); a switch by setting, and a test, are open. A multi-node Garage is documented only by reference.
- **Image digests for reproducibility:** the web app's files are reproducible (checked); bit-identical image digests are not verified (`rewrite-timestamp` is set in the release build).
- **arm64 images** are not built (linux/amd64 only).
- **Restored data in the browser:** the restore drill checked rows, objects and health, not a member opening restored data (the drill's accounts had no stored recovery codes).
- Helm chart and SSO stay Phase 3.

**Gotchas**

- `*.localhost` resolves to `::1` first; the smoke stack binds 127.0.0.1, so Chrome gets `--host-resolver-rules=MAP *.ygg.localhost 127.0.0.1` and CI adds the names to `/etc/hosts`. WebAuthn works on the self-signed `.localhost` stack in Playwright's Chromium.
- `docker compose down` only removes networks the current file declares: after renaming a network, remove the old one by hand (`docker network rm`), or the next `up` fails on an overlapping subnet.
- Port 80/443 may be taken on a developer machine; the smoke stack uses 8080/8443 (`YGG_SMOKE_HTTP_PORT`, `YGG_SMOKE_HTTPS_PORT`), and Caddy listens on the same port inside the container so origins match.
- Garage answers refused CORS preflights with 403 *and* `Access-Control-Allow-Origin: *`; the status is what stops the browser.
- A full page load loses the unlocked keys unless the device is trusted: the smoke specs unlock with `trust: true` before navigating by URL.
- Starlight's docs tables overflow at phone width and fail axe's `scrollable-region-focusable`; the install guide's settings are a list for that reason.
