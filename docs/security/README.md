# External cryptography review (gate G2)

Yggdrasil 4 stores medical images that browsers de-identify and encrypt before upload. The hosted service may hold **real patient data only after an external cryptography review has passed and its findings are fixed** (spec §8, §18). This folder is the package for that review.

Status: **first round of the G2 review done, its fixes verified in a second round, whose findings are fixed or documented.** The external review of revision `cae5472` (round 1, [g2-review-1.md](g2-review-1.md)) found 1 high, 4 medium, 12 low and 7 informational issues, and reopened four of the pre-review's. Every finding is now fixed or documented as a limit, in five PRs: YGG1 1.3 (contracts release 1.4.0) and its adoption (PRs #108 and #109: the blocker R1-H1, R1-M2, R1-M3, R1-L2), the web app's trust and keys (PR #110), its grant scope (PR #111), and the API, export operations and documents (PR #112); the review's tracking table names each fix and its tests, and [threat-model.md](threat-model.md) §10 sums them up. The verification round ([g2-review-2.md](g2-review-2.md), revision `c65df3b`) found that every fix holds but R1-M3's for full-project processors (R2-M1, medium: the SDK runner opened a granted input the job statement does not cover), and two low issues documented as limits (R2-L1, R2-L2); PR #113 fixes R2-M1 in the SDK runner, clarifies YGG1 §6.3 and §6.2 within contracts release 1.4.0 (no wire change) and documents the rest ([threat-model.md](threat-model.md) §11). Before that round: Phase 1b was complete (WP-78 re-read this package against the code of its revision), and so were the fixes of the cryptography review before G2 ([g2-pre-review-2026-10.md](g2-pre-review-2026-10.md), PRs #101 to #107).

Before sending, an internal review ([internal-review-2026-10.md](internal-review-2026-10.md)) found 2 high, 10 medium, 23 low and 4 informational issues. The security work packages of Phase 1b (WP-38 to WP-50) fixed each one or recorded it as a documented limit; the review's *Resolution* column names the work package and the test, or the limit. WP-78 checked that every test the column names still exists and passes at the revision that closes Phase 1b, and that the code map's paths and functions are current. The rest of Phase 1b (autosave, export, the Phase 1 follow-ups; [threat-model.md](threat-model.md) §7) changed the code after the review, and is part of what is reviewed.

## What we ask the reviewers

1. Is the **YGG1 format** sound as specified: the asset container, small objects, HPKE key sealing, key derivation, key bundles, epochs and their chain, the signed log and safety codes?
2. Do the **two reference implementations** (TypeScript for browsers, Python for processors) implement it faithfully, using their libraries correctly?
3. Does the **web app** keep the promises the design rests on: private keys only inside the crypto worker, plaintext only in memory, verification before use of anything the server sends?
4. Are the **honest limits** in the threat model complete and correctly stated? Is anything there worse than we think, or anything missing?
5. Is **export** in scope and sound? Since the owner's decision of 6 October 2026 (WP-54b to WP-54g), exports are asynchronous jobs: an export worker (on the hosting server, or run by the institution) receives per-export key grants, and the archive is a **plain zip stored until a fixed expiry** behind a bearer link. It is the one place where plaintext rests server-side ([threat-model.md](threat-model.md) §3, limits 14–16; `docs/architecture.md` §18).

The questions we would most like answered are at the end of [threat-model.md](threat-model.md#questions-for-the-reviewers).

## Contents

| Document | What it covers |
| --- | --- |
| [`specs/ygg1/README.md`](../../specs/ygg1/README.md) | The format, normative: part 1 (data encryption, §1–§9) and part 2 (key management, §10–§16). Frozen at gate G1 as `specs-v1.0.0`; version 1.1 (`specs-v1.1.0`), the additions of contracts release 1.2.0 and version 1.2 (contracts release 1.3.0) and version 1.3 (contracts release 1.4.0) are summarised below. |
| [threat-model.md](threat-model.md) | Assets, adversaries, trust boundaries, what each protection holds against, the honest limits, and the questions for the reviewers. |
| [code-map.md](code-map.md) | Where each part of the format and of the key handling lives in the code, in both languages, and which tests cover it. |
| [test-vectors.md](test-vectors.md) | How to run the test vectors, the RFC 9180 vectors and the live cross-language check, and how to regenerate the vectors. |
| [g2-review-2.md](g2-review-2.md) | The second round of the G2 review, of revision `c65df3b`: a verification of round 1's fixes (all hold but R1-M3's, for full-project processors), 6 findings (1 medium, 2 low, 3 informational) and the resolution of each (PR #113). |
| [g2-review-1.md](g2-review-1.md) | The first round of the G2 review, of revision `cae5472`: the pre-review's resolutions re-checked (four reopened), 24 findings (1 high, 4 medium, 12 low, 7 informational) with evidence and fixes, the resolution of each and the fix batches. |
| [g2-pre-review-2026-10.md](g2-pre-review-2026-10.md) | A cryptography review of revision `d1b6d97` before sending: answers to the five questions, 19 findings (2 high, 7 medium, 6 low, 4 informational; G2-M7 found during the fixes) with evidence and fixes, and the resolution of each: 15 fixed, 1 noted for the next format version, 3 documented as limits, in eight batches (PRs #101 to #107). Batch 1 is YGG1 1.2 (below). |
| [internal-review-2026-10.md](internal-review-2026-10.md) | Our own review of revision `a308485` before sending: every finding with its evidence and suggested fix, and the work package that fixes or documents it. |
| [`docs/architecture.md`](../architecture.md) §4, §5, §15, §16, §18 | The design decisions behind YGG1, the deviations from the specification (deviation 3 changes how data keys are made), the honest limits as users are told them, and export (§18). |
| [`docs/spec/yggdrasil-4-platform-specification.md`](../spec/yggdrasil-4-platform-specification.md) §4, §8, §9, §10, §14 | Product behaviour: the plaintext metadata the server keeps (§4), keys and recovery (§8), sign-in (§9), processors (§10), export (§14). |

### Changes to YGG1 since `specs-v1.0.0`: version 1.1 (`specs-v1.1.0`)

YGG1 1.1 (WP-46 to WP-50) answers findings M2, H2, M3 and L20 of the internal review. It adds, without changing any version 1 layout (`git diff specs-v1.0.0 -- specs/ygg1` shows every line):

- **Key modes by writer** (§2.3): members derive object keys, processors seal them; a reader refuses `sealed` on anything a member writes.
- **Context-bound small objects, version 2** (§4.1) for entity metadata, annotation payloads, job logs and project-level text: the AAD binds the SHA-256 of the object's context (project; kind and parent row; target and task; job), and entity metadata carries a per-row revision readers keep. The version 1 functions of both implementations refuse these types (WP-50).
- **Job parameters** (§4.2): keys derived from the epoch secret, and `parametersHash` an HMAC under that key instead of a plain SHA-256 (WP-50).
- **Bound purposes** (§6.1): `bound-object-key-grant` and `bound-epoch-key` end `info` with the project's log root, so grants and wraps made for the real project do not open for a processor shown a forged log.
- **Processor output signatures** (§6.2, domain `"YGG1-OUT"`): every object a processor writes is signed with its registered Ed25519 key; members verify against the replayed log.
- **Trust anchors** (§14.2): a processor replays the log against a root or an admin's key given out of band; trust on first use only by explicit opt-in.
- **Bundle updates** (§11.5, WP-43, domain `"YGG1-BUNDLE"`): a change to an account's stored keys is signed by its identity.
- **Vectors:** `small-objects-v2.json`, `hpke-bound.json`, `key-modes.json`, `output-signatures.json`, `log-anchors.json`, `parameters-hash.json` and `keys-bundle-updates.json`, checked in both languages. `small-objects.json` now uses version 1 types only (its 1.0 entries were context-bound types, which a 1.1 reader must refuse at version 1).
- Earlier minor additions: the small-object types `project-text`, `trust-store`, `draft-store`, `index-cache` and `annotation-draft`, the client-side stores of §10.1–§10.4, and the `audit-reason` binding clarified.
The contracts stay additive: new fields are optional in JSON Schema and required by YGG1 1.1's rules, so the release is `specs-v1.1.0` (`specs/README.md`, changelog).

### After `specs-v1.1.0`: contracts release 1.2.0

The rest of Phase 1b added to YGG1 without changing any layout, AAD or purpose of 1.1 (`git diff specs-v1.1.0 specs-v1.2.0 -- specs/ygg1` shows every line). The contracts' changelog lists them under 1.2.0, to be tagged `specs-v1.2.0` on WP-78's merge commit `eadefdb`:

- **Labelmap drafts** (§10.5, WP-51): local small objects of the type `labelmap-draft` under the derived key of the asset a mask will be uploaded as, so that one key seals a local small object before it seals that asset's container (the two AADs never coincide).
- **Review drafts** (§10.6, WP-52): local small objects of the type `review-draft` under the reviewed annotation's derived key (a reason being typed, a verdict waiting to be sent).
- **Export** (WP-54b; arch §18): the context-bound types `export-parameters` (an export's parameters, granted to the export worker) and `export-link` (the link token, and a protected link's code, sealed for the project's admins), both member-written with `derived` keys and bound to the project; an export's failure details and archive location are `job-log` objects bound to the export ID, signed by the export worker like a processor's. Export workers register with the processor record of §13.3 unchanged (entry `export`). New entries in `small-objects-v2.json` and `key-modes.json`, checked in both languages.
- Outside YGG1: the export worker's API and the Yggdrasil Native Export (`specs/export/`), 2D labelmap grids and series of several volumes (`specs/geometry/volume-v1.md` §6, §7), and entity-metadata fields for multi-frame, multi-volume and radiograph orientation (`data/entity-meta-v1`).

### After the G2 pre-review: YGG1 1.2, contracts release 1.3.0

The [cryptography review before G2](g2-pre-review-2026-10.md) found two format-level gaps and one smaller one. YGG1 1.2 closes them without changing any layout, AAD or purpose of 1.1 (`git diff specs-v1.2.0 -- specs/ygg1` shows every line):

- **Project safety codes** (§15.1, G2-H1): `H("YGG1 project-safety-code" ‖ root ‖ A ‖ B)`, so comparing a code within a project also compares the project's log root; a root is checked, and re-pinned after an alert, only with one (§14.2).
- **Export-bound grants and parameters** (§4.3, §6.1, G2-H2): the purpose `export-key-grant` (`info` ends with the root and the export ID) and the type `bound-export-parameters` (bound to the export ID and its destination); export workers refuse the 1.1 forms.
- **Job-bound parameters** (§4.2, G2-L3): the type `bound-job-parameters`, bound to the job ID.
- Jobs and exports get client-chosen IDs (§7). Notes on the parameters-hash key (G2-I1) and on a removal without its rotation (G2-I2).

New vectors in `small-objects-v2.json`, `hpke-bound.json`, `key-modes.json` and `keys-safety-codes.json`. The web app, the SDK runner, the export worker and the development scripts adopt 1.2 in batch 2: they write and read only the 1.2 forms (members can still read a pre-1.2 job's `job-parameters`, flagged as not bound to the job). Batch 8 adds notes, text only: output signatures do not bind a derived asset's job or target (§6.2, G2-I3), restored keys revive old bundle updates (§11.5, G2-I4), and the first contacts of an identity reset and of processors (§14.4, G2-L6). The contracts' changelog lists it all under 1.3.0, to be tagged `specs-v1.3.0` by the owner. The other batches fix the code (web verification of server IDs, parents and revisions; manifests checked against the log; the crypto worker's upload nonces; worker export cleanup; passkey deletion) and are summarised in [threat-model.md](threat-model.md) §9.

### After the G2 review's first round: YGG1 1.3, contracts release 1.4.0

The [first round](g2-review-1.md) showed that binding a request to its export or job does not say who made it. YGG1 1.3 authenticates intent, without changing any layout, AAD or purpose of 1.2 (`git diff cae5472 -- specs/ygg1` shows every line):

- **Signed statements** (§6.3, R1-H1, R1-M3): the admin who creates an export signs its ID, worker, destination, days and parameters (`"YGG1-EXPORT"`), and the member who triggers a job its ID, processor, targets, parameters and grants (`"YGG1-JOB"`); export workers and processors verify them against their replayed log before they open any key.
- **Output signatures, version 2** (§6.2, R1-M3): the message binds the statement's hash.
- **One ID namespace per log** (§14.1, R1-M2), and **outputs after a removal** rejected (§6.2, R1-L2).
- Text: what a project safety code cannot check (§14.2, §15.1, R1-M1), key changes do not rotate (§14.3, R1-L3), local stores keep kinds apart (§10.1, §10.2), corrected byte counts (R1-I7).

New vectors `statements.json`, version 2 entries in `output-signatures.json` and namespace negatives in `keys-log.json`, checked in both languages and by the live interop check.

## The revision under review

Review one commit of `main`, named in the request: a commit of `main` whose CI is green, at or after the merge of the last batch of the pre-review fixes (PR #107). For the verification round of the first round's fixes, that is a commit at or after the merge of their last batch (PR #112), with the contracts release 1.4.0 (YGG1 1.3) tagged `specs-v1.4.0` on it by the owner, as below with the names changed. WP-78's merge commit is no longer the one to send: the fixes change the format (YGG1 1.2) and the code under review. The owner tags it, archives it and sends the tag, the commit hash and the archive, and tags the two contract releases (`specs/README.md`): `specs-v1.2.0` on WP-78's merge commit `eadefdb` (Phase 1b's contracts, the last commit before YGG1 1.2), and `specs-v1.3.0` on the reviewed commit:

```bash
git switch main && git pull
git log -1 --format='%H %s'               # the commit to review; check its CI is green
C=$(git rev-parse HEAD)
git tag -s g2-review-1 -m "G2 review revision" "$C"   # signed tag on the reviewed commit
git tag specs-v1.3.0 "$C"                 # the contracts release 1.3.0: YGG1 1.2 (specs/README.md, changelog)
git tag specs-v1.2.0 eadefdb              # the contracts release 1.2.0: WP-78's merge commit
git push origin g2-review-1 specs-v1.3.0 specs-v1.2.0
git archive --format=tar.gz --prefix=yggdrasil-g2-review-1/ g2-review-1 \
  > yggdrasil-g2-review-1.tar.gz
sha256sum yggdrasil-g2-review-1.tar.gz    # send the hash with the archive, by another channel
```

Keep the archive and its SHA-256 with the review's records (for example attached to a draft GitHub release or a private issue for the review), so that findings can always be read against exactly what was sent. The archive is the whole repository at that commit (AGPL-3.0); the documents above say where to start. Findings are reported privately as `SECURITY.md` describes, and each one is tracked to a fix or an accepted, documented limit before G2 is marked passed in `docs/plan/README.md`.

## Running everything

Prerequisites: Node 26, pnpm 12, uv, and Docker for the integration tests.

```bash
make setup                                 # JS and Python dependencies (locked)
pnpm --filter @yggdrasil/crypto test       # TypeScript: vectors, RFC 9180, streaming, bundles, log
uv run pytest sdk/python-processor/tests   # Python: the same vectors, RFC 9180, streaming, interop
YGG_REQUIRE_INTEROP=1 uv run pytest sdk/python-processor/tests/test_crypto_interop.py \
  sdk/python-processor/tests/test_labelmap_interop.py   # the live cross-language check, failing without Node
make dev-up && make check                  # everything, with Postgres, S3 (Garage) and Mailpit
make e2e                                   # the browser suite, golden path included
```

[test-vectors.md](test-vectors.md) has the details.
