# WP-19 · Data access layer

- **Status:** todo
- **Phase:** 1 — MVP *(re-validate at G1)*
- **Depends on:** WP-08, WP-11 (read the WP-12 findings first)
- **Spec:** §4 (consequences of encrypting content), §5 (range reads), §12 (worklist); `docs/architecture.md` §4.7, §5

## Goal

The client data layer:

1. a decrypting loader that fetches only the chunks it needs;
2. the encrypted project index, searched locally;
3. the worklist tree.

## Scope

- **Decrypting loader** (in the crypto worker):
  - batch presigned-URL requests;
  - HTTP Range reads aligned to the header and chunks;
  - decryption into ArrayBuffers;
  - a bounded LRU memory cache.
  - No Blobs and no object URLs.
- **Index:**
  - bulk-fetch entity rows with `updated_since`;
  - derive keys and decrypt in the worker;
  - normalize into an in-memory store with search and filter (pseudonym, clinical form fields, tags);
  - an encrypted IndexedDB cache using the device key.
- **Worklist:** a tree (patient → study → series) with virtualized rendering and per-node status. Add the `Tree` and virtualized `Table` components to `packages/ui`.

## Out of scope

Viewers (WP-23, WP-24) and the workspace layout (WP-20).

## Acceptance

- A performance test decrypts and indexes 100k synthetic rows in under 5 s on CI hardware. If not, record the measured numbers and a plan.
- A network assertion shows that reading chunk *k* fetches only the bytes it needs.
- The seed project is browsable in the worklist.
- `make check` is green.

## Handoff notes

_To be written by the session that executes this WP._
