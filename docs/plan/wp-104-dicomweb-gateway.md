# WP-104 · DICOMweb and FHIR gateway

- **Status:** todo
- **Phase:** 2, unified (Phase 3 list: DICOMweb and FHIR ImagingStudy, [later-phases.md](later-phases.md))
- **Depends on:** WP-103
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md), Phase 3 list: DICOMweb and FHIR ImagingStudy, first)

## Goal

Clinical tools read a project's images through a local, key-holding gateway that speaks read-only DICOMweb and FHIR ImagingStudy.

## Scope

- A gateway service the institution runs (like an export worker: its own keys, registered by an admin, per-project grants), decrypting locally and serving QIDO-RS, WADO-RS and FHIR ImagingStudy read-only.
- Docs and threat-model entry (plaintext leaves only on the institution's machine).

## Out of scope

STOW-RS (write); PACS sync.

## Acceptance

- Integration test: a DICOMweb client (e.g. dicomweb-client) lists and retrieves a seeded series through the gateway.
- Guides for new or changed pages; FormatJS messages (en and it); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
