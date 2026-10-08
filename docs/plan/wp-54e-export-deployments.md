# WP-54e · Export IV: the hosting server's export worker and institution-run workers

- **Status:** done-with-followups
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

**What exists**

- **API** (`ygg_api.exports.bundled`, `ygg_api.exports.instance`, migration `0022`): setting `YGG_EXPORT_WORKER_TOKEN` (a secret file in production, `YGG_EXPORT_WORKER_TOKEN_FILE`; compared as SHA-256 in constant time); table `bundled_export_worker` (one row: public keys, descriptor JSON and bytes, version, `keys_since`, `announced_at`; spec §4 row added). Routes: `PUT /v1/export-worker/announcement` and `POST /v1/export-worker/exports:claim` (instance token, tag `processor`, exempt from the `Origin` check), `GET /v1/export-worker` (any full session: `{bundled: null | {publicKeys, descriptor, descriptorBytes, version, keysSince, announced}}`). `processors.api._caller` accepts the instance token on the routes of a `bundled` export worker whose keys are announced (403 for other registrations, 409 `export-worker-stale` when stale). `exports.api.lease()` is shared by both claims. Registration with the announced keys is `deployment = bundled` and must carry the announced descriptor bytes; `ExportWorkerOut.stale`; create/start refuse a stale registration (409 `export-worker-stale`) and `worker` for a bundled one. New keys: instance audit event `export-worker.keys`, and the unfinished exports of registrations of other keys are cancelled (`export.cancel`, no actor, purge deferred).
- **Contracts** (`specs/export/api-v1.md` §7, Unreleased in `specs/README.md`): schemas `export/api/announcement-request-v1`, `announcement-response-v1`, `bundled-claim-v1` with fixtures; problems `export-worker-stale`, `not-announced`.
- **SDK** (`yggdrasil_processor.export.bundled`, CLI): `ygg-export-worker bundled --url --token-file --state-dir [--storage-endpoint] [--wait] [--once] [--chunk-mib]` and `ygg-export-worker health --state-dir [--max-age]`; the shipped `export-worker-bundled.json` (destinations `host` only). Keys made on first start in the state dir (`export-worker-keys.json`, mode 600), announced on start and every 10 minutes, `alive` touched every 15 s; per claim an `ExportWorker` with the instance token, the root from the claim and a pin in `<state>/trust/<registration>.json`, refreshed before every export. `StorageEndpoint` (an httpx2 transport) sends presigned URLs to another address keeping the signed Host.
- **Deployment:** `deploy/docker/export-worker.Dockerfile` (`yggdrasil-export-worker`, uid 10004, `/state` volume, entry point `ygg-export-worker`, default `bundled`), built by `make images`, published and signed by `release.yml` (matrix `export-worker`, digest in the release notes). `deploy/compose.yml` service `export-worker` (profile `export-worker`, hardened like the others, network `exports` internal with `api` and `garage`, volume `export-worker-state`, secret `export_worker_token`, health check), the API's `YGG_EXPORT_WORKER_TOKEN_FILE`; `deploy/init-env.sh` writes `export_worker_token`, `--missing` adds it to an existing secrets directory; `.env.example` documents `COMPOSE_PROFILES=export-worker`, `YGG_EXPORT_WORKER_IMAGE`, `YGG_EXPORT_WORKER_CHUNK_MIB`.
- **Scripts:** `node scripts/export.ts register --bundled | --keys <file> [--descriptor] [--token-out]`, `start --worker <id> [--skip n] [--patients n] [--destination] [--days] [--link-out]`, `status --export <id>` (opens the sealed link copy). `scripts/seed/project.ts`: `withApi`, `YGG_SEED_API_URL`, `YGG_SEED_WEB_ORIGIN`; `scripts/seed.ts`: `YGG_SEED_ADMIN` (a JSON command array), so the seed and the export script run against another stack.
- **Development:** `deploy/dev.env` sets a development `YGG_EXPORT_WORKER_TOKEN`; `make export-worker` runs the bundled worker against `YGG_EXPORT_WORKER_URL` (default :8000), state in `.seed/export-worker`.
- **Smoke:** `deploy/smoke.sh` turns the profile on (and `YGG_EXPORT_PART_MAX_ENTRIES=16`), checks the export worker's hardening and reachability (API and Garage S3 only; not Postgres, Garage RPC/admin, Caddy or the internet), seeds `seed-demo` through the stack, registers the bundled worker with `scripts/export.ts`, exports a three-part and a one-part selection, downloads them with curl (`--remote-name-all $(curl …?format=txt)`, `curl -L` with the redirect to the storage host's `octet-stream` / `attachment` / sandbox CSP answer) and tests every zip.
- **Tests:** `apps/api/tests/test_export_deployments.py` (5): the bundled worker end to end (announcement, `GET /v1/export-worker`, `bundled` registration, disclosure on the row and in the chain, the claim validated against `bundled-claim`, download, storage quota, instance token scope); lost keys making registrations stale and cancelling a queued export; the storage endpoint against Garage (403 without the Host, 200 with it); an institution-run worker as separate processes (`ygg-processor keygen`/`public-keys`, `ygg-export-worker check` and `run --once` with `--root` and `--output-dir`; no object under `exports/{project}/`; the private keys searched for in every column of every table (raw, base64, hex, with a positive control), in the API's settings and in the bundled worker's state; `external`, no `export.operator-visible`; expiry through the sweep, then the running worker deletes its copy and the export shows `purged`); a forged log (another genesis record) refused before any claim. `sdk/python-processor/tests/test_export_bundled.py` (6). The authz sweep lists the three new operations (gate `INSTANCE_WORKER`, and `USER`).

**Verification** (this session)

- `make check`: green (pytest 1244 passed, 7 skipped, with `test_export_deployments.py`, `test_export_bundled.py` and the authz sweep; specs 380; crypto 338; scripts 11; web 372 with the messages check; lint, Biome, ruff, mypy, tsc, the workflow check).
- `make gen`: no drift after the final commit.
- Acceptance, **bundled** (dev): `make dev-up`, `make migrate`, an API on :8193 and `make export-worker` against it, `node scripts/export.ts register --bundled` (`deployment: bundled`), `start --patients 1` (21 inputs): ready in 0.3 s, `curl -L` on `/x/<token>` (through the API) gave a 283,790-byte zip that `unzip -t` accepts; the chain of that export: `export.create`, `export.operator-visible`, `export.link`, `export.grant`, `export.claim`, `export.ready`, `export.download`. Also `test_the_bundled_worker`.
- Acceptance, **institution-run**, **expiry at the worker**, **forged log**: `test_an_institution_run_worker`, `test_a_forged_log_is_refused` (above).
- **Smoke:** `make smoke` green: hardening (export worker included), the bundled worker healthy and announced, a three-part export downloaded with `--remote-name-all` from `?format=txt` and a one-part export with `curl -L` through `/x/<token>` on the app's host to the storage host's inert answer, every zip valid; then the Playwright suite, 19 passed. Quota: covered by `test_the_bundled_worker` (the project's `storage_used` includes the archive).
- `make images` (the new Dockerfile built), actionlint (the pinned image `security.yml` uses) on the workflows: no findings.
- Not run: `make e2e` (no web change; CI runs it).

**Deviations and decisions**

- **Opt-in by Compose profile** (`COMPOSE_PROFILES=export-worker` in `deploy/.env`), not a `YGG_EXPORT_WORKER=bundled` setting: Compose reads the variable from the same file and leaves the service out of `pull`, `build` and `up` when it is off. The API always mounts the token (`init-env.sh` writes it; `--missing` adds it on upgrades), so turning the worker on needs no API change.
- **`decrypted_by = bundled`** is WP-54b's `exports.operator_visible` (true for a bundled worker); no new column.
- **The bundled worker reaches the API and Garage directly** on its own internal network (`exports`), not through Caddy's public names (the WP's "network aliases on caddy" example): presigned URLs go to `http://garage:3900` with the Host they were signed for (`--storage-endpoint`), so the worker needs neither a TLS trust store nor the `proxy` network (from which the API trusts `X-Forwarded-For`), and it has no other route.
- **Institution-run: one process per registration** (per project), not several `project=root` pairs: the CLI, trust pin and token are per registration already, and a process per project keeps one project's token and root apart (systemd template unit and `docker run` in the SDK README).
- **Bundled registrations still get a token** (the processor registration response requires one); the bundled worker never uses it. Revoking it revokes the registration, as for any worker.
- **Root from the server:** the claim names the project's root (SHA-256 of the genesis record); the worker still pins it per registration, so a later change of history is refused.
- **Lost keys** cancel the unfinished exports of the stale registrations at the announcement (`export.cancel` with no actor) rather than leaving them to the build timeout; registrations stay (revocation and removal remain the admins' signed actions).
- **New audit action** `export-worker.keys` (instance chain), not in arch §18's list before; added there.
- **`GET /v1/export-worker`** is open to any full session (the keys are public; the Export page needs it before an admin chooses); it answers `bundled: null` when the server has no token.
- **`scripts/export.ts`** selects entities and assets (no annotations): annotation selection by task, label and status is WP-54f's.

**Follow-ups**

- WP-54f: the Export page's registration of the bundled worker (`GET /v1/export-worker`, the disclosure first), the `stale` flag (offer "register again"), `operatorVisible` on rows; `scripts/export.ts` shows the selection, grants, parameters and link sealing to reuse.
- Owner: whether the hosted service runs the bundled worker (README "owner's actions"); release notes must tell operators to run `deploy/init-env.sh --missing` (a new secret file) on their first upgrade past this WP.
- Optionally a liveness hint on `GET /v1/export-worker` (the worker re-announces every 10 minutes; `announced` is there for the UI to show).

**Gotchas**

- `deploy/dev.env` now sets `YGG_EXPORT_WORKER_TOKEN`, so every development API (tests, seed, E2E) accepts that token; `test_export_deployments.py` sets its own and deletes the announcement afterwards.
- The instance routes are under `/v1/export-worker/` (exempt from the `Origin` check); the member route is `GET /v1/export-worker` (no trailing slash).
- `make export-worker` defaults to the API on :8000; point `YGG_EXPORT_WORKER_URL` at another API when :8000 is not yours.
- In the smoke stack `scripts/seed.ts` and `scripts/export.ts` sign in through Caddy from the host, a few codes per run; they run before the Playwright suite.

### Owner decisions (follow-up)

Recorded after WP-54f (branch `wp/54f-followup-owner-decisions`); where they differ, they supersede the notes above.

- **The owner confirmed this WP's choices 1–7** as reported at its merge (the deviations and decisions above). One of them is changed by the decision below: the bundled worker is no longer opt-in.
- **The bundled export worker is an integrated part of the platform:** the `export-worker` service of `deploy/compose.yml` has no profile and runs by default, and the hosted service runs it. Operators turn it off with `YGG_EXPORT_WORKER_REPLICAS=0` in `deploy/.env` (the service's `deploy.replicas`, default 1; Compose then creates no container and removes a running one on the next `up`). A leftover `COMPOSE_PROFILES=export-worker` does nothing. `.env.example`, `init-env.sh` (its `--missing` run says so on upgrades), the install guide, the release notes in `release.yml`, `CLAUDE.md`, the SDK README, arch §17 and §18 and `docs/plan/README.md` (owner's actions) follow; `deploy/smoke.sh` no longer sets the profile, so the smoke proves the default. See WP-54f's follow-up for the verification.
