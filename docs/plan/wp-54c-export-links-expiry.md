# WP-54c · Export II: archive parts, links, downloads, expiry, revocation, purge and quotas

- **Status:** todo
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

*Written by the session that executes this WP.*
