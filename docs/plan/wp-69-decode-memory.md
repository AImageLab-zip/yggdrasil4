# WP-69 · Decode paths and viewer memory

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: viewer and formats)
- **Depends on:** WP-38 (JPEG Baseline colour without Blobs), WP-68
- **Spec:** §5, §12; `docs/architecture.md` §4.7, §11

## Goal

Every decode path the viewer claims is tested end to end without plaintext Blobs, browsers without WebCodecs still show PNG and JPEG images, and an open series is not held in memory twice.

## Inputs from earlier WPs

- WP-23: untested decode paths: multi-frame and colour DICOM; JPEG Baseline, JPEG 2000 and HTJ2K DICOM; JPEG pictures; EXIF orientations other than 6 and 7.
- WP-23, arch §11: browsers without WebCodecs `ImageDecoder` (Safari at the time) get a message instead of PNG/JPEG images; there is no fallback.
- WP-23: an open DICOM series is held twice (Part 10 buffers and decoded frames), plus the 256 MiB chunk LRU.
- WP-38: JPEG-Baseline colour frames go to the worker codec; `img-src` has no `data:`.

## Scope

- A fixture set (generated, de-identified) covering each transfer syntax and photometric interpretation the loader supports, and every EXIF orientation 1–8; an E2E that opens each and compares a few pixel values with expected ones, with the golden path's Blob and CSP assertions.
- A decode fallback for PNG and JPEG pictures without `ImageDecoder` (the WASM codecs already shipped for DICOM, or a vetted pure decoder), never through an `<img>` element or Blob.
- Release Part 10 buffers once frames are decoded (or decode lazily from the chunk cache); measure memory before and after on the 512² × 300 CT of the perf spec and record it.

## Out of scope

New formats (WP-68). Multi-frame volumes (WP-66).

## Acceptance

- E2E decode matrix passes in Chromium; the fallback path is forced (feature flag hiding `ImageDecoder`) and passes for PNG and JPEG.
- `YGG_PERF=1` run of `e2e/perf.spec.ts` reports the heap with the series open, lower than before (both numbers in the handoff).
- `make check` and `make e2e` are green.

## Handoff notes

*Written by the session that executes this WP.*
