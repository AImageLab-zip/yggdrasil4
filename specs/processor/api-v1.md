# Processor HTTP API v1

Status: v1, frozen at gate G1 (`specs-v1.0.0`). Payload schemas: [`api/`](api), `$id` `urn:ygg:schema:processor:api:<payload>:1`. Implemented by the server in WP-29 and WP-29b and by the Python SDK in WP-30.

A processor is an annotator that runs outside the platform (spec §10). It pulls work over HTTPS, so it needs no inbound ports. It never sees plaintext it was not granted, and it encrypts everything it writes. The key words MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Conventions

- **Base path:** `/v1`. Bodies are `application/json` and validate against the named schema.
- **Errors** are RFC 9457 `application/problem+json`, with `type` URNs `urn:ygg:problem:<slug>`. The API foundation (WP-04) defines the generic ones (validation 422, not found 404, and so on). This API adds:

  | `type` | Status | Meaning |
  | --- | --- | --- |
  | `urn:ygg:problem:invalid-token` | 401 | Missing, unknown, rotated or revoked token |
  | `urn:ygg:problem:forbidden` | 403 | The token does not belong to the processor in the path, or the caller lacks the permission |
  | `urn:ygg:problem:lease-lost` | 409 | The lease expired, the job was requeued or cancelled, or the lease ID is stale |
  | `urn:ygg:problem:epoch-mismatch` | 409 | Something was sealed to an epoch that is no longer current; refresh the context and re-seal |
  | `urn:ygg:problem:upload-incomplete` | 409 | Results reference an asset that is not uploaded and completed, or whose size differs |
  | `urn:ygg:problem:checksum-mismatch` | 409 | On `uploads:complete`, a stored object's SHA-256 differs from the one requested; the object is deleted, so request the slot again and upload it again |
  | `urn:ygg:problem:invalid-output` | 422 | A result's task is not among the lease's outputs, its type differs from the task's, or its target is outside the job |
  | `urn:ygg:problem:quota-exceeded` | 409 | The project's storage quota would be exceeded |
  | `urn:ygg:problem:not-a-processor` | 403 (claim), 422 (job creation) | An export worker's token on `jobs:claim`, or a job for an export worker |

- **Processor authentication.** Processor endpoints take `Authorization: Bearer <token>`. A token is scoped to one project and one processor, stored hashed, and rotatable and revocable at once.
- **IDs** are UUIDv7. A processor generates the IDs of the objects it writes, because they are bound into the ciphertext.
- **Export workers** (`specs/export/api-v1.md`) are registrations of another kind with the same `processor` record: they share `GET /context` and `GET /log`, never receive jobs, and processors never receive exports.

## 2. Keys and encryption

Formats are defined in `specs/ygg1` (WP-02, WP-03).

1. **Keys.** The operator generates an X25519 and an Ed25519 keypair (`ygg-processor keygen`). The public keys go into the admin-signed registration.
2. **Pinning.** The processor is configured with a trust anchor obtained out of band (the project's log root, or an admin's Ed25519 key; specs/ygg1 §14.2, YGG1 1.1) and refuses a log that does not match it; trust on first use needs the operator's explicit opt-in. It pins the root, follows later admin changes through the signed log (`GET …/log`), and verifies the current epoch record against them before sealing anything.
3. **Inputs.** Each input object has a `key` (`KeyAccess`):
   - `{ epoch, grant }`: per-job access. The triggering client HPKE-sealed the object key to the processor's X25519 key, since YGG1 1.1 with purpose `bound-object-key-grant`, bound to the project's log root (specs/ygg1 §6.1).
   - `{ epoch, mode: "derived" }`: full-project access. Derive the key from the epoch secret, opened through the wrap chain in the context (the wrap's purpose is `bound-epoch-key` since YGG1 1.1).
   - `{ epoch, mode: "sealed", sealedKey }`: full-project access. Open `sealedKey` with the epoch private key.
4. **Parameters** are UTF-8 JSON that MUST validate against the descriptor's `parameters` schema. The triggering client encrypts them as a `GrantedPayload` (`common/v1`): since YGG1 1.2 a context-bound small object of type `bound-job-parameters`, bound to the project and the job's ID, which the client chooses and sends as the job-create request's `id` (specs/ygg1 §4.2; a version 1 `job-parameters` object before, bound to nothing but its own ID), under its object key, and that key HPKE-sealed to the processor's X25519 key with purpose `bound-object-key-grant` (`object-key-grant` before YGG1 1.1). Since YGG1 1.1 a member's client derives the key from the epoch secret and the payload's ID (specs/ygg1 §4.2), so every member can open the parameters; before, it was random. `parametersHash` is `HMAC-SHA256(K, "YGG1 parameters-hash" ‖ plaintext)` in lowercase hex, under that key `K` and over the exact plaintext bytes (YGG1 1.1, review finding L20: the server stores it in plaintext, so a plain hash would let it try likely parameters); a job without parameters states the SHA-256 of the empty string. Members' clients compare the hashes a job's results state with the HMAC of the job's parameters; a plain SHA-256, as processors stated before 1.1, does not match. A processor opens the parameters with the job ID of its lease and MUST refuse a job whose parameters do not open as `bound-job-parameters` (G2-L3: otherwise the server could attach one job's parameters to another).
5. **Statement** (since 1.4.0, YGG1 1.3 §6.3; review finding R1-M3). Grants and bound parameters say which job a key belongs to, never who asked: anyone can seal a key to the processor's public key. The triggering member therefore signs a job statement (the job's ID, the processor's registration ID, the targets, the parameters' ID, epoch and the SHA-256 of their `ciphertext`, and for per-job access the count and digest of the grants), sent as the job-create request's `statement` and in every lease (`statement`, a `SignedStatement` of `common/v1`). The reference server requires it and checks that it is the caller's, a member's of the log, and names the request (422 `invalid-statement`). Before it opens any key, a processor MUST verify it against the log it replayed (a member's signature; the lease's job, its own registration, the lease's targets, parameters and grants, computed from the objects whose key is a grant) and MUST refuse a job without one. A job whose inputs changed after it was queued (an input deleted) no longer matches its statement and fails; it is triggered again.
6. **Outputs.** Everything a processor writes uses key mode `sealed`: a fresh random key per object, HPKE-sealed to the current epoch's public key. That covers assets (YGG1 container) and annotation payloads, log lines and error details (YGG1 small objects; context-bound version 2 since YGG1 1.1, specs/ygg1 §4.1). Annotation payloads validate against `urn:ygg:schema:annotation:payload:1`; log lines and error details against `…:job-log-entry:1`. Since YGG1 1.1 the processor signs every output with its Ed25519 key (specs/ygg1 §6.2) and sends the signature with it: `signature` in an upload slot request and in each `SealedPayload`. The schemas keep the field optional so that 1.0 documents stay valid; the server refuses a write without one (422) and members' clients reject an unsigned output. Since 1.4.0 (YGG1 1.3) the signature is version 2, binding the SHA-256 of the job's statement; the server stores that hash with each result revision and derived asset (`statementHash` in the members' API) from the job, and members' clients verify with it.
7. **Processors' outputs as inputs** (since 1.4.0). A lease lists another processor's output (a derived asset, a processor's annotation revision) with `writtenBy`: the writing registration, its output signature and, for version 2, the statement hash. With full-project access a processor MUST verify it (YGG1 §2.3, §6.2) before it uses a `sealed` key, and MUST apply the key modes of §2.3 to every input: a member-written patient, study, series, source asset (one with `meta`) or annotation (its envelope's actor a user) under a `sealed` key is refused.
8. **Epoch checks.** The server rejects outputs sealed to a non-current epoch (`epoch-mismatch`). The processor then reloads the context, verifies the new epoch record and seals again.

## 3. Job lifecycle

```
queued ──claim──▶ claimed ──heartbeat(running)──▶ running ──uploads / heartbeat(uploading)──▶ uploading
   ▲                 │                                │                                          │
   └── lease expiry ─┴────────────────────────────────┴──────────────────────────────────────────┘
complete: running | uploading → succeeded        fail: claimed | running | uploading → failed
cancel (member): any non-final state → cancelled  third lease expiry → expired
```

- A claim returns a **lease**. Every later call carries its `lease` ID, which fences out a processor whose lease was lost.
- Heartbeats renew the lease; send one every `heartbeatSeconds`. If the lease expires, the job returns to `queued`. After three expired leases it becomes `expired`.
- Final states: `succeeded`, `failed`, `expired` and `cancelled`.

## 4. Processor endpoints

All paths start with `/v1/processors/{processorId}`, where `processorId` is the server ID returned at registration.

| Method and path | Request | Response |
| --- | --- | --- |
| `GET /context` | — | 200 `context` |
| `GET /log?after={seq}` | — | 200 `signed-log` |
| `POST /jobs:claim` | `claim-request` | 200 `lease`, or 204 when no job arrived within `wait` seconds |
| `POST /jobs/{jobId}:heartbeat` | `heartbeat-request` | 200 `heartbeat-response` |
| `POST /jobs/{jobId}/logs` | `job-log-request` | 204 |
| `POST /jobs/{jobId}/uploads` | `upload-request` | 200 `upload-response` |
| `POST /jobs/{jobId}/uploads:complete` | `upload-complete-request` | 204 |
| `POST /jobs/{jobId}/results` | `results-request` | 200 `results-response` |
| `POST /jobs/{jobId}:complete` | `complete-request` | 200 `job` |
| `POST /jobs/{jobId}:fail` | `fail-request` | 200 `job` |

- **Context.** Returns the registration, the current manifest (version, document and, since 1.3.0, its exact `text`), the current epoch with its signed record, and, for full-project access, the epoch key wrap and chain. Reload it when a lease names a newer manifest version or epoch. A processor MUST check the manifest against the replayed log (review finding G2-M6): the version is the log's latest `manifest` record, the SHA-256 of `text`'s UTF-8 bytes is that record's `sha256`, and it acts on the document parsed from `text`, never on `document` alone; a context without `text`, or with another hash, is refused. A context older than the log (a version published between the two reads) is read again.
- **Claim.** A long poll that waits up to `wait` seconds (default 30, at most 60). Jobs are handed out oldest first, each to exactly one claimant. The lease lists:
  - the targets;
  - the output bindings as task refs;
  - the sealed parameters;
  - every object the job may read: patients, studies and series with their encrypted metadata (series also with their plaintext de-identification receipt, `deidReceipt`, since WP-54d, and every entity with its plaintext `site` ID since WP-54g), assets with presigned GET URLs (Range requests work), and annotations with their envelope and encrypted payload.
  - Encrypted metadata is a YGG1 1.1 small object bound to the project, the object's kind, its `parent` and its `metaRevision` (specs/ygg1 §4.1); members' payloads are bound to the envelope's target and task ref. A processor MUST open them with exactly these values and refuse the job when they do not verify: the server could otherwise move a row to another parent or re-target an annotation.
- **Heartbeat.** Renews the lease and may move the job to `running` or `uploading`. The response carries the job status: on `cancelled` the processor MUST stop.
- **Logs.** Encrypted progress and log lines. `seq` increases per job; a repeated `seq` is ignored, so retries are safe.
- **Uploads.**
  - Request slots for output assets, giving the target the asset belongs to (one of the job's targets, or an object inside one), ciphertext size, SHA-256, chunk size and sealed key. The quota is checked at this point.
  - Each slot is a single presigned `PUT` or a multipart upload (part URLs and part size). The first upload request moves the job to `uploading`.
  - The URLs store only the declared bytes. A `PUT` URL signs the container's length, `Content-Type` and SHA-256: send exactly the slot's `headers` (`Content-Type` and `x-amz-checksum-sha256`), or storage refuses the request. A part URL signs the part's length.
  - After uploading, call `uploads:complete`. The server checks sizes (HEAD) and the SHA-256, completes multipart uploads (ListParts) and checks the quota again. An object of another size (`size-mismatch`, 422) or SHA-256 (`checksum-mismatch`, 409) is deleted; request the slot again and upload it again.
- **Results.** Annotations, each with a processor-generated ID, a task ref from the lease's `outputs`, type, target, `parametersHash`, the sealed payload, and the completed assets it references.
  - The server sets the provenance (processor ID and descriptor version, job ID, method, parameters hash), revision 1 and the status: `proposal`, or `accepted` when the task has `autoAccept`.
  - Every asset a result references MUST have been requested by this job for the result's target (`invalid-output` otherwise).
  - Re-posting an identical annotation ID returns the stored envelope; a different body for an existing ID is a conflict.
- **Complete or fail.** Ends the job. `fail` MAY carry sealed error details. `complete` on a job that already succeeded returns it unchanged.

## 5. Member endpoints

These endpoints are called from a member's browser session, not with a processor token.

| Method and path | Who | Request | Response |
| --- | --- | --- | --- |
| `POST /v1/projects/{projectId}/processors` | admin | `registration-request` | 201 `registration-response` |
| `POST /v1/projects/{projectId}/processors/{processorId}/token` | admin | — | 200 `token-response` |
| `DELETE /v1/projects/{projectId}/processors/{processorId}/token` | admin | — | 204 |
| `POST /v1/projects/{projectId}/jobs` | admin, or annotator allowed to run processors | `job-create-request` | 201 `job` |
| `POST /v1/projects/{projectId}/jobs/{jobId}:cancel` | admin, or the member who created the job | — | 200 `job` |

- **Registration.**
  - The manifest MUST contain a processor entry with the request's `processor` ID and the same `access`.
  - The signed `processor` record (specs/ygg1 §13.3) commits to the registration ID, the manifest entry ID, the SHA-256 of the exact descriptor bytes, both public keys and the access mode. The admin's client generates the registration ID (UUIDv7); the server adopts it as the processor's `id`. The server checks the record structurally and appends it to the signed log; clients and the processor verify it.
  - The token appears only in this response.
- **Token rotation and revocation.** Rotation replaces the token and the old one stops working at once. Revocation sets the processor to `revoked`. Revoking a full-project processor also needs an epoch rotation (WP-10).
- **Job creation.**
  - The client sends the targets, the parameters (a `GrantedPayload`, also for full-project access), and, for per-job access, one `KeyGrant` per input object: every patient, study, series, asset and annotation the job reads.
  - The server rejects grants for non-current epochs and requests whose grants do not cover the inputs.
  - Triggers (`manual`, `on-upload`) run in clients, because only clients can re-seal keys.

Job and log listings for members, and the audit entries for every job and key grant, belong to the project API (WP-29, WP-31). They are not part of this contract.
