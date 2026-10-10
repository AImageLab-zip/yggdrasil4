# Running the test vectors

YGG1's vectors live in [`specs/ygg1/vectors/`](../../specs/ygg1/vectors) as JSON with lowercase hex byte strings; YGG1 §9 and §16 describe each file. Both reference implementations must accept every positive vector byte for byte and reject every negative one with the stated error code (YGG1 §5: `invalid-argument`, `malformed`, `authentication-failed`, `rejected`).

| File | Covers | Checked by |
| --- | --- | --- |
| `object-keys.json` | §2.1 derivation | TypeScript, Python |
| `assets.json` | §3 container: positive vectors, and truncation, chunk swaps, splices, wrong ID or key | TypeScript, Python |
| `small-objects.json` | §4 small objects of version 1 types (since 1.1; the 1.0 file used context-bound types, see YGG1 §9), with mutations, wrong type, ID, revision or key, and a context-bound type refused by the version 1 functions | TypeScript, Python |
| `hpke.json` | §6 HPKE sealing with `info` (fixed ephemeral keys), and wrong purpose, subject, epoch or recipient | TypeScript, Python |
| `rfc9180.json` | The RFC 9180 vector of this suite in base mode (from the CFRG repository) | TypeScript, Python |
| `keys-bundles.json` | §11 bundles and every slot kind | TypeScript |
| `keys-bundle-updates.json` | §11.5 bundle updates signed by the identity (WP-43), and every change the server must refuse | TypeScript, Python |
| `keys-epochs.json` | §12 epoch secrets, wraps and the chain | TypeScript, Python |
| `keys-log.json` | §13–§14: 18 records of every type, the replayed state, and 39 rejected histories (signers who are not admins, bad signatures, tampered or trailing bytes, forks, replays, gaps, a changed root, removing the last admin, reused invitations, and since 1.3 an ID the log already used for another kind) | TypeScript, Python |
| `keys-safety-codes.json` | §15, and since 1.2 project safety codes (§15.1) under the log's root and a forged history's root | TypeScript |
| `small-objects-v2.json` | §4.1 (YGG1 1.1) context-bound small objects of every type, and moved rows, other project, kind, target, task or job, relabelled and rolled-back revisions, versions 1 and 3, bad contexts; since 1.2 job and export parameters (§4.2, §4.3), and another job, export or destination | TypeScript, Python |
| `hpke-bound.json` | §6.1 (1.1) bound grants and processor wraps, and another root, no root, unbound purposes, another subject or recipient; since 1.2 export grants, and another export, no export, an export on a job grant | TypeScript, Python |
| `key-modes.json` | §2.3 (1.1) every object kind, writer and key mode | TypeScript, Python |
| `output-signatures.json` | §6.2 (1.1) signatures of each output type by `keys-log.json`'s processor, sealed to epoch 2, and another signer, sealed key, object, revision, epoch, content, type, root or processor; since 1.3 version 2 signatures (with a statement hash), one read as the other, another statement, and an output sealed after the processor's removal | TypeScript, Python |
| `statements.json` | §6.3 (1.3) export and job statements signed by `keys-log.json`'s members, and other fields, another root, signers who are not admins, were removed, never joined or use replaced keys, flipped signatures, statements changed after signing, malformed encodings, and fields an encoder refuses | TypeScript, Python |
| `log-anchors.json` | §14.2 (1.1) first replays against a root or an admin-key anchor, and an operator's forged history of the same project | TypeScript, Python |
| `parameters-hash.json` | §4.2 (1.1) job parameters' keys derived from the epoch secret and their `parametersHash` (an HMAC), with the plain SHA-256 of version 1 that a reader refuses | TypeScript, Python |

Python implements what a processor needs (all of part 1 with YGG1 1.1, epochs, the log and its anchors of part 2), so it skips bundles and safety codes.

## Commands

From a checkout with `make setup` done (Node 26, pnpm 12, uv):

```bash
# TypeScript: every vector file, RFC 9180, streaming encryption, bundles, the log, device slots.
pnpm --filter @yggdrasil/crypto test

# Python: the same vectors (part 1, epochs, the log), RFC 9180, streaming decryption.
uv run pytest sdk/python-processor/tests/test_crypto_vectors.py \
  sdk/python-processor/tests/test_crypto_rfc9180.py \
  sdk/python-processor/tests/test_crypto_keys.py \
  sdk/python-processor/tests/test_crypto_stream.py \
  sdk/python-processor/tests/test_crypto_v11.py \
  sdk/python-processor/tests/test_crypto_statements.py

# Both at once, live: Python encrypts fresh objects that TypeScript decrypts, and the reverse,
# and each signs statements and output signatures (version 2) the other verifies
# (needs Node; YGG_REQUIRE_INTEROP=1 turns a missing Node into a failure, as in CI).
YGG_REQUIRE_INTEROP=1 uv run pytest sdk/python-processor/tests/test_crypto_interop.py

# The SDK on every supported Python (3.10 to 3.14), as CI runs it:
uv run --isolated --no-project --python 3.10 --with "./sdk/python-processor[volumes]" \
  --with pytest pytest sdk/python-processor/tests
```

The test files: `packages/crypto/tests/{vectors,rfc9180,keys,stream,device,v11,statements}.test.ts` and `sdk/python-processor/tests/test_crypto_{vectors,rfc9180,keys,stream,interop,v11,statements}.py` (with `ygg1_vectors.py`, the Python vector loader).

## Regenerating

The vectors are generated deterministically from fixed inputs by `packages/crypto/scripts/gen-vectors.ts` (part 1), `gen-key-vectors.ts` (part 2) and `gen-v11-vectors.ts` (YGG1 1.1 to 1.3, `statements.json` included); `rfc9180.json` is copied from the RFC's vectors. Regenerating must reproduce the committed files exactly:

```bash
pnpm --filter @yggdrasil/crypto gen
git diff --exit-code specs/ygg1/vectors     # no output: the vectors match the code
```

CI runs the same check for every generated file (`make gen`, workflow `web`), the TypeScript tests (`web`), the Python tests on five Python versions and the live interop check (`sdk`).

## Writing a third implementation

A reviewer who wants an independent check can implement a reader in any language from `specs/ygg1/README.md` alone and run it over these files: the positive vectors give every intermediate value (keys, `info`, AADs, headers), and the negative vectors name the error expected at each mutation.
