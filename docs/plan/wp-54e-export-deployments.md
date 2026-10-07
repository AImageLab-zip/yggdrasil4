# WP-54e · Export IV: the hosting server's export worker and institution-run workers

- **Status:** in-progress
- **Phase:** 1b — pre-G2 hardening and completion (3b. Export)
- **Depends on:** WP-54d
- **Spec:** §14 (which worker), §16 (self-hosting, backups); `docs/architecture.md` §17, §18; the install guide (`apps/landing/src/content/docs/docs/install.mdx`)

## Goal

The same export worker runs in two shapes: as an optional service of the production Compose file that any project can choose, with the operator's visibility recorded, and on an institution's own machine, where the host never holds its keys.

## Inputs from earlier WPs

- **WP-54d:** `ygg-export-worker` (SDK extra `export`), its descriptor, the `host` and `worker` destinations, the purge confirmation.
- **WP-54b:** `processors.deployment` (`external` so far), the export-worker routes; **WP-54c:** export storage under the bucket's `exports/` prefix (owner decision: no second bucket) and `storage-bootstrap`.
- **Deployment** (WP-36, WP-38, WP-45): `deploy/compose.yml` (`caddy`, `api`, `worker`, `migrate`, `postgres`, `garage`; networks `proxy`, `egress`, `data`), `deploy/init-env.sh`, `.env.example`, `deploy/docker/*.Dockerfile`, `release.yml` (signed images by digest), `deploy/smoke.sh` and `apps/web/e2e-prod`. Presigned URLs are signed for the public storage host (`YGG_S3_URL`), which a container inside Compose must reach with that Host header (for example network aliases on `caddy`).
- **Processor trust** (WP-48): `--root` / `YGG_PROCESSOR_ROOT` and `--tofu`; a state volume for the pin.

## Scope

- **Image:** `deploy/docker/export-worker.Dockerfile` (`yggdrasil-export-worker`: the SDK with the `export` extra, non-root, read-only root filesystem, a state volume), built by `make images`, published and signed by `release.yml` like the others.
- **Bundled service:** `export-worker` in `deploy/compose.yml`, behind a Compose profile so an operator opts in (`YGG_EXPORT_WORKER=bundled` or the profile; record which). It creates its keys in its volume on first start and announces its public keys and descriptor with `YGG_EXPORT_WORKER_TOKEN` (written by `init-env.sh`, compared as a hash) to an instance route; `GET /v1/export-worker` tells signed-in admins whether a bundled worker exists and gives its keys and descriptor. It acts for every registration whose keys are the announced ones (`deployment = bundled`, set by the server at registration from the keys) and takes each project's root from the server. If its keys change (lost volume), its registrations stop working and admins must register it again: the API says so.
- **Disclosure, server side:** an export started on a bundled worker records `decrypted_by = bundled` and appends `export.operator-visible`; the bundled worker offers only the `host` destination.
- **Institution-run mode:** documented and tested: `ygg-processor keygen`, `public-keys`, registering it (the public keys pasted by an admin, WP-54f's dialog; until then the script below), `--root` per project (several `project=root` pairs, or one process per project: choose and record), `--output-dir` for the `worker` destination, a systemd unit and a `docker run` example with the state volume.
- **Script:** `node scripts/export.ts register|start|status` (like `scripts/processor.ts`): on `seed-demo` as its admin, registers a worker (bundled or from given keys), selects a subset, grants keys with `packages/crypto`, starts an export and prints the link, so the shapes can be exercised before the UI.
- **Docs:** the install guide (enabling the bundled worker and what it means: the operator can see exports while packaging; the bucket's `exports/` prefix out of backups), the SDK README (running an institution worker), arch §17 and §18, `CLAUDE.md` commands.

## Out of scope

The Export page and the registration dialog (WP-54f). External S3 and multi-arch builds (WP-76).

## Acceptance

- **Bundled:** with `make dev-up` plus the bundled worker (the dev equivalent of the profile), `node scripts/export.ts start` produces a ready export whose link downloads a valid zip; the export row says `bundled` and the audit chain holds `export.operator-visible` next to `export.create`.
- **Institution-run, host never holding keys:** keys generated outside the API in a temporary directory (the "institution"), the worker started with `--root` of the project and `--output-dir`: the export completes at the `worker` destination; `exports/{project}/` holds nothing for it; no private key of the worker exists in the database, the API's settings or the bundled worker's volume (the test searches them for the key bytes); `deployment` is `external`; the audit chain has no `export.operator-visible`. A forged log served to it is refused (WP-48's anchor).
- **Expiry at the worker:** after the export expires, the institution worker deletes its local archive and the export shows `purged_at`.
- **Smoke:** `make smoke` runs with the bundled worker enabled: the service is healthy, announces its keys, and an export started through `scripts/export.ts` against the smoke stack becomes ready and downloads through `/x/<token>` on the app's host with the storage host's inert headers, with curl too (`curl -L` on the link, and `?format=txt` with `--remote-name-all` for a multi-part export; owner decision on WP-54c). The bundled worker's archives count against the project's storage quota.
- `make images` builds the new image; `make check` is green; actionlint passes on `release.yml`.

## Handoff notes

*Written by the session that executes this WP.*
