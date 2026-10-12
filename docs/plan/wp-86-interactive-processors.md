# WP-86 · Interactive processors (click-to-segment)

- **Status:** done-with-followups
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

**What exists**

- **Contracts 1.10.0 / YGG1 1.5.** `processor/descriptor-v1`: trigger `interactive` and `interaction` (`mode: segment`, `prompts`: `point`, `negative-point`, `box`), required with that trigger and only with it, which also forces per-job access and the `series` level (an `allOf` if/then). Manifest processor `trigger` gains `interactive`. `session` on `job-create-request`, `job`, `lease`, `claim-request`. `processor/api-v1.md` §6 (sockets, events, close codes, framing `u32be(len) ‖ JSON header ‖ body`, the `segment` messages `ready`, `prompt`, `mask` (u32be run lengths), `error`). `ygg1/README.md` §4.4: `K_s = HKDF(K_parameters, salt ∅, "YGG1 session-key" ‖ jobId)`, context-bound type `session-message` with context `projectId ‖ jobId ‖ label(sender) ‖ u32be(seq)`; vectors `ygg1/vectors/session-messages.json` (`packages/crypto/scripts/gen-session-vectors.ts`), checked by `packages/crypto/tests/session.test.ts` and `sdk/python-processor/tests/test_crypto_session.py`. Both implementations: `sessionKey`/`sealSessionMessage`/`openSessionMessage` (TS `session.ts`), `session_key`/`seal_session_message`/`open_session_message` (Python).
- **API.** Migration `0032` (`jobs.session`, `session_member_at`, `session_processor_at`, `session_seen_at`, `session_ended_at`). `job_routes._check_session` (422 `not-interactive`, `session-target`, `parameters-required`, `interactive-only`); claims filter on `session`; `processors/sessions.py`: the two WebSocket routes and `SessionHub` (relay over `LISTEN`/`NOTIFY` channel `ygg_session`, created in the app's lifespan as `app.state.sessions`); `cancel_job` notifies both sockets; `expiry.expire_leases` cancels expired sessions, `cancel_idle_sessions` (same periodic task) cancels queued ones left behind. Setting `YGG_SESSION_IDLE_SECONDS` (300). `auth.sessions.authenticate` and `processors.api.authenticate` were split out of the dependencies for the sockets. Authz sweep: `WEBSOCKET_GATES` + `test_every_websocket_has_a_gate` / `test_every_websocket_by_every_actor`. Tests: `tests/test_sessions.py` (relay both ways incl. a 300 kB frame, refusals, every way a session ends, idle, no requeue, `processors/*/descriptor.json` valid), `tests/asgi_ws.py` (in-process ASGI WebSocket client), `test_processor_sdk.py::test_region_grow_session_end_to_end` (the SDK against the real API on a NIfTI phantom).
- **SDK.** `yggdrasil_processor.session` (`Message`, `Session`, `Prompt`, `mask_message`, `error_message`, `encode_mask`/`decode_mask`), `Runner(None, session_handler=…, connect=…)`, `ProcessorApi.session_url`, `claim(session=True)`; CLI `ygg-processor serve module:handler` (same flags as `run`); dependency `websockets>=13`. Example `examples/region-grow` (numpy region growing). Tests `tests/test_session.py` (fake API + in-memory socket).
- **Web.** Crypto worker `sealSessionMessage`/`openSessionMessage`/`endSession` (keys wiped on lock); `processors/session.ts` (`InteractiveSession`, framing, `decodeMask`); `processors/api.ts` `createJob(…, { session })` (`runJob` wraps it); `annotate/assist.ts` (`useAiAssist`, `AssistContext`, helpers `planeAxes`, `voxelOf`, `proposalVoxels`, `proposalSelector`), `annotate/outline.ts` (mask → pixel-edge outline of the largest region), `annotate/AssistPanel.tsx` (anchors `assist`, `assist-toggle`, `assist-status` with `data-status`, `assist-proposal`, `assist-keep`, `assist-discard`, `assist-stop`, `assist-latency`, `assist-error`, `assist-resume`, `assist-label`, `assist-not-kept`); `WorkspaceLabelmaps.paint`, `WorkspaceShapes.addShape`; viewer-shell `AssistLayer`/`AssistLayerContext`; cornerstone `AssistOverlay` in every volume view (`assist-overlay`, `assist-point`). Wizard/catalog/processors page know the `interactive` trigger. Vite's `/v1` proxy forwards WebSockets (`ws: true`). Guide: the generated workspace tour adds an `assist` step to tasks bound to an interactive entry (`guide.task.assist`).
- **`processors/sam-click/`**: the SAM processor's descriptor (validated by the API tests) and a README for implementing and running it with `serve` on a GPU machine.
- **Docs:** architecture §12 "Interactive processors", spec §10, threat model limit 26 and §13, SDK README, CLAUDE.md (`serve`), later-phases item 24.

**Verification:** `make check` green (pytest 1690 passed, 8 skipped; web Vitest 569 passed). `CI=1 make e2e` on a fresh `ygg_e2e`: 169 passed, 3 skipped (opt-in), including the new `e2e/interactive.spec.ts` (labelmap: click → proposal → keep → "Mask saved." / "All changes saved."; polygon: kept outline saved as a polygon; both session jobs `succeeded`; axe on the panel).

**Deviations and decisions**

- **The session key derives from the parameters' key** rather than a new grant or HPKE purpose: the statement already authenticates that object (its hash) and only members and the processor hold its key; HKDF keeps uses apart (G2-I1). Sessions therefore always carry parameters (`{}` at least).
- **Interactive implies per-job** (schema rule): "grants as narrow as a per-job job's".
- **Results are proposals, not signed outputs**: masks are not signed by the processor (members can derive the key, threat-model limit 26); kept results are the member's own annotations, so nothing of the processor is stored.
- **Relay through PostgreSQL `NOTIFY`**, because production runs several uvicorn workers; no new service.
- **No resume**: each side connects once per session; a dropped socket ends it and the member starts another.
- **Volume viewer only**: AI assist works on series-level labelmap and polygon tasks in the volume viewer (voxel prompts on the canonical geometry); asset-level (2D picture) tasks and the stack viewer have no assist yet.

**Follow-ups**

- AI assist on pictures and stack-viewer series (asset-level tasks; prompts in pixel space; the protocol would need a `target` on prompts).
- Box prompts in the web app (the protocol and SDK carry `box`; the overlay sends points only).
- The live TS/Python interop check (`test_crypto_interop.py`) does not yet cross-check session messages live (the shared vectors do).
- The SAM processor itself (owner, on a GPU machine; `processors/sam-click/README.md`).
- WP-92 reuses the session, relay and `serve`: add a `transcribe` interaction mode and its message types; framing is already generic (binary bodies both ways).

**Gotchas**

- WebSocket routes are not in OpenAPI: list new ones in `WEBSOCKET_GATES`.
- The `Origin` middleware sees HTTP only; the member socket checks `Origin` itself.
- The member must not send before the processor's `ready` (the server ends the session with `protocol`).
- Tests drive sockets in-process with `asgi_ws.Socket`; `sessions.POLL_SECONDS` is patched to 0.2 s there.
