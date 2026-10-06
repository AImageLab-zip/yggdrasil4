# WP-68 · More file formats in the viewer and ingest

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: viewer and formats)
- **Depends on:** WP-42 (NRRD and parser limits); after WP-54g (the last export WP)
- **Spec:** §5, §7, §12; `docs/architecture.md` §3 (Other formats), §11

## Goal

The common NRRD and NIfTI variants and 16-bit PNGs are accepted and shown correctly, radiographs show orientation letters, and stacks in linked cells follow navigation.

## Inputs from earlier WPs

- WP-18, WP-24: NRRD `hex` and `bzip2` encodings and detached NRRD are refused by the viewer; NIfTI `.hdr/.img` pairs and multi-file NRRD are refused at ingest.
- WP-42: de-identification re-serializes NRRD payloads (hex decoded; bzip2 refused unless a vetted decoder exists).
- WP-23: radiographs get no orientation letters (Patient Orientation (0020,0020) is unused); 16-bit PNGs show at 8 bits.
- WP-24: in a linked hanging-protocol cell, a stack fallback does not follow linked navigation.

## Scope

- Ingest and view NIfTI `.hdr/.img` pairs (one asset after de-identification) and multi-file (detached, `data file:` list) NRRD; NRRD `hex` is converted to raw at de-identification; `bzip2` follows WP-42's decision (decoder or a clear refusal message).
- Orientation letters on 2D DICOM from Patient Orientation, and from the image orientation where present.
- 16-bit PNG decoded at full depth (WebCodecs or the WASM path), with window and level.
- Stack fallbacks in linked cells follow the linked position (nearest slice by position, or by index when there is no geometry).

## Out of scope

Decode-path testing and memory (WP-69).

## Acceptance

- Vitest and ingest tests with generated fixtures for each format (hdr/img pair, detached multi-file NRRD, NRRD hex, 16-bit PNG).
- E2E: upload and open each new format; a DX image shows orientation letters; a 16-bit PNG's window changes reveal values above 255; a linked stack cell follows navigation.
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
