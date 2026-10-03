# WP-32 · Superadmin backend I: usage, actions, crypto-shredding

- **Status:** todo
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

_To be written by the session that executes this WP._
