# WP-32 · Superadmin backend and project requests

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1; may run alongside frontend WPs)*
- **Depends on:** WP-05, WP-10, WP-11, WP-25, WP-29
- **Spec:** §2 (superadmin row), §8 (how superadmins help), §11 (step 1), §13 (superadmin console), §16 (request form fields)

## Goal

Instance administration built only on plaintext metadata. Also: the project request flow and crypto-shredding deletion.

## Scope

- **Usage metadata:**
  - projects table: status, storage used against quota, patients, studies, annotations, members, last activity, jobs failed in 7 days, recovery mode;
  - project detail: storage by modality, uploads and annotations over time, active users over 7 and 30 days, task completion, members with last sign-in, processors with job history.
- **Project requests:**
  - a public endpoint whose email is verified by OTP (purpose `verify-email`, WP-05), with the §16 fields;
  - an inbox with approve, decline and ask-for-details;
  - approving creates a project shell and invites the requester as its admin.
- **Users:**
  - search, suspend, sign-in history;
  - **reset identity**: increments the user's key generation and removes the bundle. Admin clients then need an explicit confirmation before re-wrapping (WP-14).
- **Instance health:** database, storage, queue depth, email delivery, version, pending migrations.
- **Actions:** change quotas, set read-only, archive.
- **Delete = crypto-shred:** destroy all wraps, chain entries and sealed keys in one transaction, then purge the blobs with a background job.
- **Audit export** of the instance and project chains.
- **Prometheus metrics** at `/metrics`, protected or bound internally.

## Out of scope

The console UI and the public form UI (WP-33).

## Acceptance

- Endpoint tests, including authorization: superadmin only, with a passkey session.
- After crypto-shredding, no key material for the project remains, and the purge job removes its objects from Garage.
- `make check` is green and the OpenAPI client is regenerated.

## Handoff notes

_To be written by the session that executes this WP._
