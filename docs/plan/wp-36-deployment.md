# WP-36 · Production deployment

- **Status:** todo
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

_To be written by the session that executes this WP._
