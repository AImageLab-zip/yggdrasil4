# External cryptography review (gate G2)

Yggdrasil 4 stores medical images that browsers de-identify and encrypt before upload. The hosted service may hold **real patient data only after an external cryptography review has passed and its findings are fixed** (spec §8, §18). This folder is the package for that review.

Status: **prepared, not yet sent.** The project owner reviews this package, picks the reviewers and the revision, and sends it. Nothing here has been seen by an external reviewer yet.

Before sending, an internal review ([internal-review-2026-10.md](internal-review-2026-10.md)) found 2 high, 10 medium, 23 low and 4 informational issues. They are fixed, or recorded as documented limits, by the Phase 1b work packages (`docs/plan/README.md`), which also update this package; send it only once Phase 1b is done.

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
| [`specs/ygg1/README.md`](../../specs/ygg1/README.md) | The format, normative: part 1 (data encryption, §1–§9) and part 2 (key management, §10–§16). Frozen at gate G1 as `specs-v1.0.0`; later minor additions are listed below. |
| [threat-model.md](threat-model.md) | Assets, adversaries, trust boundaries, what each protection holds against, the honest limits, and the questions for the reviewers. |
| [code-map.md](code-map.md) | Where each part of the format and of the key handling lives in the code, in both languages, and which tests cover it. |
| [test-vectors.md](test-vectors.md) | How to run the test vectors, the RFC 9180 vectors and the live cross-language check, and how to regenerate the vectors. |
| [internal-review-2026-10.md](internal-review-2026-10.md) | Our own review of revision `a308485` before sending: every finding with its evidence and suggested fix, and the work package that fixes or documents it. |
| [`docs/architecture.md`](../architecture.md) §4, §5, §15, §16, §18 | The design decisions behind YGG1, the deviations from the specification (deviation 3 changes how data keys are made), the honest limits as users are told them, and export (§18). |
| [`docs/spec/yggdrasil-4-platform-specification.md`](../spec/yggdrasil-4-platform-specification.md) §4, §8, §9, §10, §14 | Product behaviour: the plaintext metadata the server keeps (§4), keys and recovery (§8), sign-in (§9), processors (§10), export (§14). |

### Changes to YGG1 since `specs-v1.0.0`

Additive only (minor releases of the contracts, `specs/README.md` changelog): the small-object types `project-text`, `trust-store`, `draft-store`, `index-cache` and `annotation-draft`; §10.1–§10.4 (client-side stores keyed from the identity or the device key, and the index cache under the device key); the `audit-reason` binding clarified. Nothing in the wire format of v1.0.0 changed. `git diff specs-v1.0.0 -- specs/ygg1` shows every line.

## The revision under review

Review one commit of `main`, named in the request. To pin it, the owner tags it (for example `g2-review-1`) and sends the tag, the commit hash and the archive:

```bash
git tag -s g2-review-1 <commit>          # signed tag on the reviewed commit
git archive --format=tar.gz --prefix=yggdrasil-g2-review-1/ g2-review-1 \
  > yggdrasil-g2-review-1.tar.gz
sha256sum yggdrasil-g2-review-1.tar.gz
```

The archive is the whole repository at that commit (AGPL-3.0); the documents above say where to start. Findings are reported privately as `SECURITY.md` describes, and each one is tracked to a fix or an accepted, documented limit before G2 is marked passed in `docs/plan/README.md`.

## Running everything

Prerequisites: Node 26, pnpm 12, uv, and Docker for the integration tests.

```bash
make setup                                 # JS and Python dependencies (locked)
pnpm --filter @yggdrasil/crypto test       # TypeScript: vectors, RFC 9180, streaming, bundles, log
uv run pytest sdk/python-processor/tests   # Python: the same vectors, RFC 9180, streaming, interop
make dev-up && make check                  # everything, with Postgres, S3 (Garage) and Mailpit
make e2e                                   # the browser suite, golden path included
```

[test-vectors.md](test-vectors.md) has the details.
