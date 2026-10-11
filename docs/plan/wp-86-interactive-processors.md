# WP-86 · Interactive processors (click-to-segment)

- **Status:** todo
- **Phase:** 2 (item 24, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 24 and the owner's decisions there first)

## Goal

A member clicks on the image and an interactive processor (e.g. AImageLab's SAM-based model) returns a mask while they work.

## Scope

- A session is a job with a signed statement (YGG1 1.3 §6.3) and per-job access to the series it opens; descriptor `interaction` capability; registration unchanged.
- A persistent connection (WebSocket) browser–API–processor; prompts (points, boxes, negative points) go to the processor and masks come back encrypted under the job's keys; the server relays ciphertext only.
- SDK: an interactive mode (`ygg-processor serve`) and a trivial CPU test processor (region grow) for the tests.
- The SAM-based click-to-segment processor: its descriptor in `processors/sam-click/` and a README saying how to implement and run it with the SDK's interactive mode on a GPU machine.
- **Processing algorithms are not implemented here** (owner, 11 October 2026): the WP adds the platform support, the processor's descriptor (manifest entry) in `processors/`, and documentation for a future session that implements and activates it on a GPU machine. Tests use a trivial CPU test processor, not the real algorithm.
- Workspace: an "AI assist" tool on labelmap and polygon tasks; each result is a proposal the member keeps, edits or discards; latency shown.
- Security: the session ends on lock, sign-out or idle; its grants are as narrow as a per-job job's; document it in the threat model.

## Out of scope

Video prompts (after WP-87).

## Acceptance

- E2E with the test processor: click, receive a mask, keep it, autosave.
- SDK tests; authz sweep gates for the new routes.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
