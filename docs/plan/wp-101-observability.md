# WP-101 · Observability

- **Status:** todo
- **Phase:** 2 (item 16, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 16 and the owner's decisions there first)

## Goal

The API, worker and export worker emit OpenTelemetry traces and metrics.

## Scope

- OTel SDK in the services, an optional collector in compose, no patient data or ciphertext in spans.

## Acceptance

- A test that spans carry no request bodies; traces visible in a local collector.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
