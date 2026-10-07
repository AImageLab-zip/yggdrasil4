# WP-54c · Export II: archive parts, links, downloads, expiry, revocation, purge and quotas

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (3b. Export)
- **Depends on:** WP-54b
- **Spec:** §4 (Export, Export archive rows), §14 (link, expiry, audit), §16 (backups); `specs/export/api-v1.md`; `docs/architecture.md` §8, §9, §17, §18

## Goal

An export worker can store an archive's parts in the export bucket and mark the export ready; the export then has a link that works without signing in, checks expiry and revocation on every request, redirects to an inert, resumable download, and stops for good at expiry or revocation, when the files are deleted.

## Inputs from earlier WPs

- **WP-54b:** `ygg_api/exports/` (tables, member and worker routes, lease fencing), the contract `specs/export/api-v1.md` with the parts, complete and purge routes still unimplemented, the small-object type `export-link`.
- **Storage** (`apps/api/src/ygg_api/storage.py`, WP-38, WP-39): presigned GETs force `application/octet-stream` and `attachment`; Caddy's S3 site adds the sandbox CSP; `presign_upload_part` signs the part's length. WP-39 found that Garage verifies per-part checksums when the upload is created with `ChecksumAlgorithm=SHA256`, and that HeadObject returns checksums only with `ChecksumMode=ENABLED`. `storage-bootstrap` sets CORS and the abort rule for the asset bucket; Garage runs `--single-node --default-bucket` in `deploy/compose.yml`.
- **Sweeps:** `instance/purge.py` (`purge_sweep` every 15 minutes, `abort_stale_uploads(..., prefix)`, `tombstone_abandoned`); rate limits in `auth/ratelimit.py`; coarse networks for sessions in `auth/sessions.py`.
- **Caddy** (`deploy/caddy/Caddyfile`): `/v1/*` goes to the API, everything else to the SPA fallback.

## Scope

- **Export storage:** `YGG_S3_EXPORT_BUCKET` (Compose and dev: a second bucket `ygg-exports`, created by `storage-bootstrap`; if Garage's single-node mode or the key's rights cannot create it, the prefix `exports/` of the main bucket, recorded in arch §18 and the install guide). Its own CORS (GET and HEAD only, Range), an abort rule for incomplete multipart uploads longer than `YGG_EXPORT_BUILD_TIMEOUT_HOURS`, and an expiration rule as a backstop if the implementation supports one (test it; record the answer). The asset sweeps never touch it.
- **Parts** (worker routes): open archive part `n` (a multipart upload created with `ChecksumAlgorithm=SHA256` under `x/{export}/{random}/part-NNNN.zip`); a URL per multipart part requested with that part's length and SHA-256, both signed; complete part `n` (CompleteMultipartUpload with the parts' checksums; size from HEAD; never a read-back); abort part `n`. Progress and the export's `uploading` state follow. Quota: each part URL reserves its length against the project's export quota (`projects.export_quota_bytes`, migration; default the storage quota; settable through the superadmin quota action and the console's quota form); `export-quota-exceeded` otherwise.
- **Complete:** all parts complete → `ready`, `ready_at`, `expires_at = ready_at + days`; audit `export.ready`; an email to the creating admin that the export is ready (with a link to the Exports page, never the download link). For the `worker` destination, complete carries only sizes and SHA-256s and the sealed location note; `…:purged` records the worker's confirmation (`export.purge`).
- **Links:** member routes to set the link (`PUT …/exports/{eid}/link`: the token's SHA-256 and its sealed copy, `export-link`; replacing it stops the old token, audit `export.link`) and to revoke (`POST …/exports/{eid}:revoke`: the link stops at once, a job deferred in the same transaction deletes the objects and aborts open uploads; audit `export.revoke`). Tokens are made by the client (`ygx_` + 256 random bits, URL-safe); the server refuses another shape.
- **Public routes** (no session, no cookies, outside the `Origin` check because they are GETs): `GET /x/{token}` and `GET /x/{token}/{n}` routed by Caddy to the API (not the SPA). Expiry and revocation are checked first (410), unknown tokens are 404 and rate-limited per address; a single-part export answers 303 to a presigned GET of its part, a multi-part export answers a small index (parts with sizes and SHA-256 as JSON, or a minimal HTML page under the app's CSP: choose and record) and each `/x/{token}/{n}` answers 303. Presigned GETs live `YGG_EXPORT_DOWNLOAD_URL_TTL_SECONDS` (86,400), clamped to `expires_at`. Each request records its time and coarse network (`export_downloads`) and increments the count; `export.download` is audited at most once per export, coarse network and hour. Caddy's and the API's access logs redact the token.
- **Sweep:** `exports.sweep` (every 15 minutes): ready exports past `expires_at` become `expired` (audit `export.expire`) and lose their objects; failed, cancelled and revoked exports lose theirs; exports not ready within `YGG_EXPORT_BUILD_TIMEOUT_HOURS` (default 72) fail; `purged_at` is set once storage is empty; reconciliation lists the export bucket (internal client) and deletes every object without a live export. Deletion is idempotent and safe to repeat.
- **Docs:** arch §8, §9, §17 and §18 to what was built; the install guide's backup section says to exclude the export bucket or prefix from backups and replication, and why; `.env.example` documents the new settings.

## Out of scope

The worker program (WP-54d). The bundled worker and its Compose service (WP-54e). The Export page, the link page in the SPA and the copy-link action (WP-54f).

## Acceptance

- `apps/api/tests/test_export_links.py` (real Garage), with parts uploaded by the test through the worker routes:
  - a part URL refuses more bytes and other bytes than declared; completion needs every part; the export becomes `ready` with `expires_at` = `ready_at` + days;
  - signed out (no cookies), `GET /x/{token}` answers 303 to a presigned GET whose response is `application/octet-stream` with `Content-Disposition: attachment`; a `Range: bytes=…` request on it answers 206 with exactly those bytes; a resumed download (`curl -L -C -` against the link, or the same with httpx) completes and matches the SHA-256;
  - a multi-part export's link lists its parts and each part redirects;
  - after the clock passes `expires_at` the link answers 410 at once, and after `exports.sweep` the objects are gone (HEAD 404, the export bucket's listing for that export empty) and `purged_at` is set;
  - after a revoke the link answers 410 at once and, once the deferred job ran, the objects are gone; a replaced link's old token answers 404 and the new one works;
  - an unknown token is 404 and the tenth miss from one address within a minute is 429; no presigned URL issued outlives `expires_at`;
  - downloads are counted per request; ten requests from one coarse network in an hour give one `export.download` audit event;
  - the export quota refuses a part that would exceed it;
  - reconciliation deletes an object planted in the export bucket with no export row; the asset sweeps leave the export bucket alone.
- `test_authz_sweep.py` lists the new operations (the public ones as public).
- `make check` is green; `make gen` has no drift; `make smoke` is green with Caddy's `/x/*` route.

## Handoff notes

**What exists**

- **Export bucket** (`settings.py`, `storage.py`, `admin.py`, `health.py`): `YGG_S3_EXPORT_BUCKET` (default `ygg-exports`; the settings refuse the asset bucket's name), `Storage.for_exports(settings)` (`app.state.export_storage`, dependency `ExportStorage`), `bootstrap_exports` (CORS GET/HEAD with `Range`; lifecycle: abort incomplete multipart uploads after ⌈build timeout⌉ days + 1, expire objects after that + 30 days, i.e. 4 and 34 days by default; Garage v2.4.1 accepts both), `presign_checked_part` + `checked_part_headers` (a part URL signing `Content-Length` and `x-amz-checksum-sha256`), `create_multipart_upload(key, checksum=True)`, `list_keys`. `ygg-admin storage-bootstrap` provisions and configures both buckets; `/v1/health/ready`'s `storage` pings both. `deploy/garage/init.sh` creates `ygg-exports` and `ygg-exports-e2e` and lets the dev key create buckets (the API tests make one per session). Settings `YGG_EXPORT_BUILD_TIMEOUT_HOURS` (72), `YGG_EXPORT_DOWNLOAD_URL_TTL_SECONDS` (86,400), `YGG_EXPORT_LINK_MISSES_PER_MINUTE` (9); `deploy/compose.yml` and `.env.example` pass and document them.
- **Migration `0020`**: `export_parts`, `export_chunks`, `export_downloads`, `exports.location`, `projects.quota_export_bytes` (copied from the storage quota). Spec §4's Export row now lists the open upload and the chunks' sizes and SHA-256.
- **Worker routes** (`exports/archive.py`, tag `processor`): `POST …/exports/{eid}/parts`, `…/parts/{n}:complete`, `…/parts/{n}:abort`, `…/exports/{eid}:complete`, `GET …/exports/purges`, `POST …/exports/{eid}:purged`. The lease lists the completed parts (`exports/api.py`). `:fail`, the third lease expiry, cancel, revoke and the quota failure defer `exports.purge_export`.
- **Member routes** (`exports/links.py`, tag `exports`): `PUT …/exports/{eid}/link` (`{token, link: EncryptedText}`), `POST …/exports/{eid}:revoke`. `ExportOut` (list and detail) gains `size`, `parts` (number, size, SHA-256) and `link` (the sealed copy); the detail gains `location`.
- **Public routes** (`exports/links.py`, tag `links`, outside `/v1`): `GET /x/{token}` (303 for one part; JSON index for several, or to `Accept: application/json`) and `GET /x/{token}/{n}` (303). Caddy routes `/x/*` to the API; Vite's dev server proxies `/x/` too. The API's access log writes `/x/<redacted>` (`logs.loggable_path`); Caddy keeps no access log.
- **Sweep** (`exports/sweep.py`): `exports.sweep` every 15 minutes (expire, build timeout, purge ended `host` exports, reconcile the whole bucket), `exports.purge_export` (queue `purge`), `schedule_purge`. **Email** (`exports/notify.py`): `exports.send_ready_email` to the creating admin, linking `/projects/{id}/exports`.
- **Quota** (`exports/quota.py`): `used_bytes(project_id)`; `Quotas.exportBytes` on project creation (defaults to the storage quota), the superadmin `PATCH …/quotas`, `AdminProject.usage.exportBytes`; the console's quota dialog has an "Export archives" field and the project page a fourth meter.
- **Audit:** `export.ready`, `export.link`, `export.download`, `export.revoke`, `export.expire`, `export.purge`.
- **Contract text** (`specs/export/api-v1.md`, Unreleased entry in `specs/README.md`, no schema change): the parts semantics, problem types and links (§6).
- **Tests:** `apps/api/tests/test_export_links.py` (13 tests, real Garage); the sweep lists the 10 new operations (`links_open_link`, `links_open_part` as public).

**Verification** (this session)

- `make check`: green (pytest 1175 passed, 6 skipped, with `test_export_links.py` 13 and the authz sweep listing the 10 new operations; specs 356; crypto 338; web 372 with the messages check; lint, Biome, ruff, mypy, tsc, the workflow check).
- `apps/api/tests/test_export_links.py` against the real Garage covers every acceptance item: a chunk URL refuses more bytes (403) and other bytes (400) and a PUT without the signed digest; part completion needs every chunk stored and listed; the export needs every part (`parts-incomplete`) and becomes `ready` with `expires_at = ready_at + days`; signed out, `/x/{token}` answers 303 to a presigned GET served as `application/octet-stream` + `attachment`, a Range request answers 206 with exactly those bytes and a resumed download (first half, then `bytes=n-` through a second link request) matches the SHA-256; a three-part export's link lists its parts and each redirects; past `expires_at` the link answers 410 at once and after the sweep the object is gone (HEAD 404, the prefix listing empty), `purged_at` set and `export.expire`, `export.purge` audited; after a revoke 410 at once and, once the deferred job ran, the objects are gone; a replaced link's old token is 404 and the new one works; an unknown token is 404 and the 10th miss from one address within a minute is 429; presigned URLs never outlive `expires_at`; 12 requests from two networks give 12 downloads and 2 `export.download` events; the quota refuses a chunk past it (and fails the export); reconciliation deletes objects planted with no export (and an orphan multipart upload) while the asset sweeps (`abort_stale_uploads`, `reconcile_prefixes`, `purge_assets` at +40 days) leave the export bucket alone. Also: requeued leases keep completed parts, `worker`-destination completion with a signed location, `purges` and `:purged`, cancel and failure deleting stored parts, the build timeout.
- `make gen`: no drift. `alembic check` passes in `test_migrations.py`.
- `make e2e` on a fresh `ygg_e2e`: 107 passed, 2 skipped (opt-in); `console.spec.ts` sets the export quota in the quota dialog and sees "0 B of 2 GiB".
- `make smoke`: green (19 passed), with `storage-bootstrap` provisioning both buckets on the production Garage, run twice (idempotent), and `headers.spec.ts` "export links go to the API, not the app" (Caddy routes `/x/<token>` and `/x/<token>/<n>` to the API, which answers a problem with the security headers).

**Deviations and decisions**

- **No `exports/` prefix fallback:** Garage's single-node mode and the API's key create the second bucket through the admin API (`storage-bootstrap`) and `garage bucket create` (dev), so only the bucket was built; the settings refuse an export bucket equal to the asset bucket. Arch §8, §17, §18 and the install guide say so. An S3 provider with a single bucket cannot host `host` exports.
- **Column `projects.quota_export_bytes`**, not `export_quota_bytes` as the WP named it: the other quotas are `quota_*`. The API field is `quotas.exportBytes`.
- **The link PUT carries the token itself** (`{token, link}`), not only its hash: the WP asks the server to refuse another token shape, which it can only check on the token; it stores only the SHA-256. The token travels to the server on every download anyway.
- **Index as JSON** (not an HTML page): the API renders no user-facing text outside the FormatJS catalogs. A multi-part export's link answers the index; a single-part one redirects, and answers the index to `Accept: application/json` (for WP-54f's link page). Index requests are not downloads.
- **Link answers beyond the WP:** a known token of an export not ready yet is 409 `export-not-ready`; failed or cancelled is 410 `link-gone`; a project that is not active, read-only or archived (suspended) is 409 `project-status`.
- **Revoke** is for `ready` exports only (409 `export-status` otherwise; unfinished exports are cancelled). A link can be set from the draft on (WP-54f posts it before the start), not once the export ended, and not for `worker` exports (409 `export-destination`).
- **Part restarts:** a part opened under an earlier lease is aborted and started again (new random key) on the new lease's first chunk request; the first parts call moves the export to `uploading` (a later heartbeat with `running` is then 409 `export-status`).
- **Part integrity:** each chunk is storage-verified (signed length and SHA-256); completion checks ListParts, then HEAD's size and composite checksum (SHA-256 of the chunk digests; Garage reports it without the `-N` suffix). The whole part's SHA-256 is the worker's statement (no read-back).
- **Quota failure** fails the export with the worker as actor (`export.fail`) and answers 409 `export-quota-exceeded`; the request that crossed it gets no URL.
- **`export.purge`** is also recorded when the host deletes a `host` export's files (no actor), not only for the worker's confirmation, so every deletion is in the chain. Completed part rows stay after the purge as the export's record (quota counts only unpurged exports).
- **Reconciliation** runs in every sweep (every 15 minutes) over the whole export bucket, and deletes keys that are not under a live export's prefix whatever they are. Hence the dedicated buckets for the E2E suite (`ygg-exports-e2e`) and the API tests (one per session), and the dev key's `--create-bucket` right.
- **Rate limit:** `ratelimit.hit` takes an optional `window_seconds`; link misses use a one-minute window per `client_network` and the 10th answers 429.
- **Garage gotcha:** a presigned GET's `response-content-disposition` is honoured on a 200 but not on a 206 (Range); Caddy's S3 site adds `attachment` to every answer in production, so only development lacks it on ranges.

**Follow-ups**

- WP-54d: the worker program uses `parts` (sends the slot's `headers`, chunks ≥ 5 MiB except the last of a part, at most 10,000 per part), `parts/{n}:complete` with every chunk's SHA-256 and the part's, `:complete`, and for `worker` `GET …/exports/purges` + `:purged`; a requeued lease lists `parts` to keep.
- WP-54f: the Exports page at `/projects/{id}/exports` (the ready email links it), Copy link from `ExportOut.link` (an `export-link` `EncryptedText`, id = export ID), Replace link (`PUT …/link`), Revoke; the link page, if any, reads the JSON index (`Accept: application/json`); `make e2e` uses `ygg-exports-e2e`.
- `make smoke` drives `/x/*` only with an unknown token; WP-54e's smoke downloads a real export through it.

**Gotchas**

- The API tests set `YGG_S3_EXPORT_BUCKET` in `os.environ` and clear `get_settings`'s cache in the `settings` fixture, so background tasks (which call `get_settings()`) use the session's bucket; the bucket is emptied and deleted at the end of the session. A crashed session leaves an empty-ish `ygg-exports-test-*` bucket behind (harmless; `garage bucket list` shows it).
- S3 multipart parts other than the last must be at least 5 MiB, or completion fails (`upload-invalid`); a single-chunk part can be any size. A PUT of more bytes than signed on a large body may surface as a connection reset rather than a 403.
- `test_unknown_tokens_are_rate_limited` waits for the next minute when it starts in the last 10 seconds of one (fixed windows).

### Owner decisions (follow-up)

Applied after the merge (branch `wp/54c-followup-owner-decisions`); where they differ, they supersede the notes above.

1. **One bucket, prefix `exports/`.** `YGG_S3_EXPORT_BUCKET`, `Storage.for_exports`, `ExportStorage`, `bootstrap_exports`, the second bucket in `storage-bootstrap` and readiness, `ygg-exports-e2e`, the per-session test buckets and the dev key's `--create-bucket` right are gone (`deploy/garage/init.sh` is back to one bucket). Keys are `exports/{project}/{export}/{random}/part-NNNN.zip`. `Storage.bootstrap(web_origins, export_build_timeout_hours)` sets prefix-filtered lifecycle rules: `p/` aborts uploads after a day, `exports/` after the build timeout (days, +1) and expires objects after build timeout + 31 days (Garage v2.4.1 accepts them; `test_storage.py`). CORS is per bucket, so the assets' rule covers export downloads. The asset sweeps list only `p/`; the export sweep lists and deletes only under `exports/`; `purge_project` also deletes `exports/{project}/`. **Shared-bucket reconciliation** (arch §18): it deletes keys and uploads of exports that are rows of its own database and purged, and anything under `exports/` older than `orphan_age` (build timeout + 31 days); everything else may be another database's and stays. It refuses a prefix outside `exports/` and keeps the real clock when the sweep runs with a moved `now`. The API tests delete their project's `exports/{project}/` after each test. Docs: arch §8, §9, §16, §17, §18, spec §4, §14, §16, the threat model, the install guide (rclone `--exclude "exports/**"`; no volume snapshots of Garage as backups, since they cannot leave a prefix out), `.env.example`, `CLAUDE.md`.
2. **The link PUT carries the token**: unchanged.
3. **curl downloads.** `GET /x/{token}?format=txt` answers the URL list (`text/plain`, `no-store`): one absolute URL per part, `{YGG_WEB_ORIGINS[0]}/x/{token}/{n}/export-{export id}-part-NNNN.zip`; `GET /x/{token}/{n}/{name}` answers as `/x/{token}/{n}` (operation `links_open_named_part`, public in the authz sweep); `?format=json` asks for the JSON index. Documented in `specs/export/api-v1.md` §6 (Unreleased), `specs/README.md`, the install guide ("Export downloads") and arch §18. `test_curl_downloads` runs the curl binary against the app served by uvicorn on a real port: `curl -L -O` and `-o` on a single-part link, a resumed `-C -` download, `--remote-name-all $(curl … ?format=txt)` and `xargs -n 1 curl -L -O` for a three-part export.
4. **`export.purge` with no actor**: unchanged.
5. **One quota.** Migration `0021` drops `projects.quota_export_bytes`; `Quotas.exportBytes`, `QuotasUpdate.exportBytes`, `ProjectUsage.exportBytes`, the console's "Export archives" field and meter are gone. `data.assets.storage_used` adds the live `host` archives' bytes (`exports.quota.used_bytes`: completed parts plus reserved chunks) to the assets', so asset uploads, processor outputs and export chunk URLs all check `quota_storage_bytes` under the project lock, and the console's storage meter includes archives. Past it a chunk URL still fails the export with `export-quota-exceeded` (the name kept; its text now names the storage quota).

**Verification** (follow-up): see the PR; `make check`, `make gen` (no drift), `make e2e` and `make smoke` were run green before merging.

**Leftovers in development:** the dev Garage still has the empty-or-stale buckets `ygg-exports` and `ygg-exports-e2e` from WP-54c (not deleted, in case a local checkout still points at them); `garage bucket delete` removes them once nothing uses them.
