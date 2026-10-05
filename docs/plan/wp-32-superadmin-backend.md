# WP-32 · Superadmin backend I: usage, actions, crypto-shredding

- **Status:** done-with-followups
- **Phase:** 1 — MVP *(may run alongside frontend WPs)*
- **Depends on:** WP-05, WP-11, WP-25, WP-29
- **Spec:** §2 (superadmin row), §4 (what superadmins see), §13 (superadmin console); `docs/architecture.md` §7, §9

## Goal

Instance administration built only on plaintext metadata, and deletion by crypto-shredding. (G1 split the original WP-32; project requests and user administration are WP-32b.)

## Inputs from earlier WPs

- `auth.sessions.Superadmin` is the dependency (passkey session required) (WP-09). Status actions go through `status.set_status(..., instance=True)`, which audits on both chains (WP-09).
- Usage sources: `assets.size` by project and `series.plugin` (live, complete, `source` and `derived` roles), counts of patients, studies, annotations (WP-25) and members, jobs (WP-29), `users.last_sign_in_at` and `sessions` (WP-05).
- Instance health (WP-04 follow-up): queue depth from `procrastinate_jobs`, pending migrations (`ScriptDirectory` heads vs `alembic_version`), version; `GET /v1/health/ready` already checks database and storage.
- Audit (WP-09): truncating a chain's tail is undetectable from the chain alone, so exports record the chain heads.
- Tombstoned rows and their objects are never purged yet; leftover multipart uploads too (WP-11 follow-up).

## Scope

- **Usage metadata:**
  - projects table: status, storage used against quota, patients, studies, annotations, members, last activity, jobs failed in 7 days, recovery mode;
  - project detail: storage by modality, uploads and annotations over time, active users over 7 and 30 days, task completion, members with last sign-in, processors with job history.
- **Instance health:** database, storage, queue depth, email delivery, version, pending migrations.
- **Actions:** change quotas, set read-only, archive, resume.
- **Delete = crypto-shred:** destroy all wraps, chain entries, sealed keys and encrypted project texts and secrets in one transaction, then purge the blobs with a background job.
- **Purges:** a periodic job deletes the objects of tombstoned assets and aborts stale multipart uploads.
- **Audit export** of the instance and project chains, with their heads.
- **Prometheus metrics** at `/metrics`, bound internally or protected.

## Out of scope

Project requests and users (WP-32b); the console UI (WP-33).

## Acceptance

- Endpoint tests, including authorization: superadmin only, with a passkey session; a superadmin who is not a member still sees no ciphertext.
- After crypto-shredding, no key material for the project remains, and the purge job removes its objects from Garage.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

**What exists** (`apps/api/src/ygg_api/instance/`, migration `0010`)

- **`usage.py`:** `GET /v1/admin/projects?status=&after=&limit=` (`AdminProject`: plaintext project fields, `quotas`, `resumeStatus`, `usage` {`storageBytes` as the quota counts it, live `patients`/`studies`/`series`/`annotations`, active `members`, `pendingMembers`, active `processors`, `jobsFailed7d` (failed or expired), `lastActivityAt` = latest audit event}, `recovery` {`mode: "re-share"`, `adminsWithKey`: active admins holding the current epoch's wrap}) and `GET /v1/admin/projects/{id}?days=` (`AdminProjectDetail`: also `storageByModality` (entry, plugin, role), `activity` (daily `asset.upload` and `annotation.create` events, sparse), `activeUsers` for 7 and 30 days (`seen`, `contributed`), `tasks` (`annotations.progress` over every site), `members` with emails, flags, `lastSignInAt`, `lastSeenAt`, `processors` with job counts by status and `lastJobAt`, `recentJobs` (50)). All correlated subqueries over plaintext columns.
- **`actions.py`:** `PATCH /v1/admin/projects/{id}/quotas` (`project.quotas`), `POST …/{id}/status` (`read-only`, `archived`, `suspended`; `active` only from read-only; a suspended project only back to `resumeStatus`; else 409 `status-transition`), `DELETE …/{id}?confirm=<slug>` (422 `confirmation-mismatch`; audits `project.delete`, deletes the project row, defers two purges). Every action locks the project row and audits both chains.
- **`purge.py`:** `purge_project(db, storage, id)` (refuses while the project exists) and the task `instance.purge_project` (queue `purge`, 20 retries a minute apart); the periodic `instance.purge_sweep` (every 15 min): `tombstone_orphans` (derived assets ≥ 1 day old, unreferenced by any revision of a live annotation, not written by an unfinished job; audited `asset.delete` without actor), `purge_assets` (objects of assets tombstoned more than `upload_grace` ago, multipart uploads aborted, `purged_at` set, batches of 500 with `SKIP LOCKED`), `abort_stale_uploads` (multipart uploads under `p/` older than a day), and Procrastinate's `delete_old_jobs` (72 h, failures included).
- **`audit_export.py`:** `GET /v1/admin/projects/{id}/audit?after=&limit=` (`ChainEventOut`: no reason, `hasReason`; works for deleted projects) and `GET /v1/admin/audit/export[?project=]` (NDJSON: header with both heads from one `REPEATABLE READ` snapshot, events, end line with `verified`/`brokenAt`; `Content-Disposition: attachment`).
- **`health.py`:** `GET /v1/admin/health` (`InstanceHealth`: `database`, `storage`, `email` probes with latency; `queue` due/scheduled/running/oldest due/failed in 24 h/live workers; email jobs sent, retried and failed in 24 h; `migrations` current vs heads; `status` `ok | degraded`).
- **`metrics.py`:** `/metrics` (outside `/v1`, not in OpenAPI), bearer `YGG_METRICS_TOKEN` (≥32 characters; unset → 404, wrong → 401); `MetricsMiddleware` counts and times requests by operation ID; instance gauges (`ygg_projects`, `ygg_assets`, `ygg_asset_bytes`, `ygg_users`, `ygg_sessions`, `ygg_annotations`, `ygg_processor_jobs`, `ygg_queue_jobs`, `ygg_queue_workers`, `ygg_build_info`). New dependency `prometheus-client`.
- **Elsewhere:** `assets.purged_at` with the partial index `ix_assets_unpurged`, a GIN index on `annotation_revisions.assets`; `Storage.delete_many`, `delete_prefix`, `list_multipart_uploads`; `mail.probe`; `jobs.defer(..., delay_seconds=)`; `audit.in_chain` (was private); audit actions `project.quotas`, `project.delete`; setting `metrics_token`. Spec §4 lists the asset's purge time; architecture §7 (*Superadmin console*), §8 (*Purges*) and §9 record the decisions; CLAUDE.md gained the plaintext-only invariant for superadmin routes.
- **Tests:** `apps/api/tests/test_superadmin.py` (12): every console route refuses anonymous callers, project admins and OTP-only superadmins; the projects table and detail (counts, storage, activity, active users, members, processors, jobs, recovery), with no ciphertext member or value anywhere (protocol, notes, secret, review reason, payloads, `enc_meta`), and member routes still 404 for the superadmin; status actions gate writes and reads and are audited in both chains; quotas; crypto-shredding (no row naming the project in any table, key wraps, epochs, secrets, revisions, job inputs, processors, log and memberships included; two purges queued; the worker's purge empties the prefix in Garage and its multipart uploads; a PUT in flight is caught by the second purge; chains survive and export verified); the purge refuses a live project; the sweep (orphans, older revisions keeping their assets, tombstones purged after the grace, stale multipart uploads) and a sweep run by the worker; health (no worker, pending migrations, unreachable SMTP); the export (heads, links, `hasReason`, tamper detection); metrics (token, gauges, HTTP counters).

**Verification:** `make check` green (pytest 779 passed, 1 skipped; Vitest specs 300, crypto 181, plugin-api 29, ui 39, scripts 7, viewer-shell 31, deid 91, cornerstone 45, ingest 19, web 151 and the plugin suites). `make gen` regenerated `apps/api/openapi.json` and `apps/web/src/api/schema.d.ts` (web typecheck green). Migration `0010` downgrades to `0009` and upgrades again on the dev database; `alembic check` clean. `make seed` against the dev database still reports "data already present". A real `ygg-worker` run registers `instance.purge_sweep` as a periodic task.

**Deviations and decisions**

- **Deletion removes the project row** rather than leaving a `deleted` status: the cascade is what guarantees that no wrap, chain entry, sealed key or encrypted text survives, and the slug becomes free. Only the audit chains (no foreign key) remain, readable by ID.
- **Exports omit encrypted reasons** (the acceptance asks that superadmins see no ciphertext). The links (`prevHash` → `hash`) and the heads still detect truncation, reordering and deletions; recomputing the hash of an event with a reason needs the members' audit listing. The server verifies the whole chain while streaming.
- **Tombstoned rows are kept** after their objects are purged (`purged_at`), because clients learn of deletions from tombstones when they sync with `updatedSince`. Deleting rows needs a retention period and a client rule to resync from scratch past it.
- **Orphaned derived assets** (the WP-29b follow-up about superseded results) are tombstoned by the sweep after a day rather than when the result is superseded, which also covers labelmap saves that never became a revision.
- **Recovery mode** is reported as `re-share` (the only launch mode, spec §8) plus `adminsWithKey`, the number that decides whether re-sharing is still possible.
- **Status actions:** `active` is settable only from `read-only`; `shell → keyed → active` stay the keys' (WP-10).
- **Metrics** are token-protected and 404 when no token is set; HTTP metrics are labelled by operation ID because FastAPI's lazily included routers give `scope["route"].path_format` without the `/v1` prefix.
- **Active users:** `seen` (sign-ins or session refreshes, account-wide) and `contributed` (an audit event in the project); reads are not audited, so a viewer who only looks counts as seen only.

**Follow-ups**

- **WP-33 (console UI):** the routes above; `confirm` is the typed slug; the export is NDJSON to save as a file (no patient data, so a Blob download is fine); `activity` is sparse (fill missing days); `jobsFailed7d` keeps its digit lowercase (explicit alias). Actor IDs in chains are users or processors; WP-32b's users routes can resolve emails.
- **WP-32b:** user search, suspension and identity reset (WP-05 and WP-10 notes); `GET /v1/users/{id}/public-keys` restriction.
- **WP-36:** set `YGG_METRICS_TOKEN` and keep `/metrics` off the public network; run at least one `ygg-worker` (purges, email, lease expiry depend on it); the health page reports `no-worker` otherwise.
- **WP-37 / later:** a retention policy for tombstoned rows (with a client full-resync rule); OpenTelemetry (spec §13) is not wired; usage queries are correlated subqueries per project, fine for hundreds of projects; add per-project caching if the table grows.

**Gotchas**

- `settings.model_copy(update=…)` does not validate: pass `SecretStr(...)` for secret settings in tests.
- pydantic's `to_camel` turns `jobs_failed_7d` into `jobsFailed7D`; give such fields an explicit alias.
- Running the worker in a test runs every queued job (emails included): restrict it (`queues=[purge.PURGE_QUEUE]`) or delete other jobs first.
- FastAPI includes routers lazily: `scope["route"]` is the original route, whose `path_format` lacks the parent router's prefix.

