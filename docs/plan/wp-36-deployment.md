# WP-36 · Production deployment

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-33, WP-35
- **Spec:** §8 (honest limits: reproducible builds, SRI, signed releases), §15 (packaging), §16 (self-hosted, backups); `docs/architecture.md` §8

## Goal

`docker compose up` on one machine gives a production-grade instance (spec §16), with hardened headers and a documented upgrade path.

## Scope

- **Dockerfiles:**
  - the API and worker image (uv, non-root);
  - a static build of the web app and the landing site, served by Caddy.
- **`deploy/compose.yml`:** api, worker, postgres, garage and caddy, with healthchecks and volumes.
- **Caddyfile:**
  - automatic TLS;
  - routes for the landing site, the app and the API;
  - a separate S3 hostname for presigned URLs.
- **Security headers:**
  - CSP with `connect-src` for the S3 host and `wasm-unsafe-eval`;
  - `frame-ancestors 'none'`, HSTS and the rest of the usual set.
  - SRI on the built assets.
- **Garage:** a production configuration template.
- **Backups:** `pg_dump` plus bucket replication guidance, stressing that backups are useless without keys.
- **Install guide:** DNS and TLS, SMTP, storage choice, the first superadmin passkey, upgrades.
- **Release workflow:** versioned images on GHCR with published hashes, and notes on reproducible builds.

## Out of scope

The Helm chart (Phase 3) and SSO (Phase 3).

## Acceptance

- A CI job starts the production compose with self-signed TLS and runs a smoke test: sign in, upload one file, view it.
- Header tests pass.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
