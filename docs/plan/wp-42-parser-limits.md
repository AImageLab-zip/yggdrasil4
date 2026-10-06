# WP-42 · Other formats' residual text and parser limits

- **Status:** todo
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-A)
- **Depends on:** WP-41
- **Spec:** §7 (de-identification of other formats), §10 (processors read inputs); `docs/architecture.md` §3 (Other formats), §11
- **Findings:** L3, L4 and unconfirmed item 3 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

NRRD, JPEG and PNG keep no free-text channel the allowlists missed, and no file a member or processor opens can exhaust memory by decompression or a lying header.

## Inputs from earlier WPs

- **L3, verified with probes through `deidentifyNrrd`, `deidentifyJpeg`, `deidentifyPng`:**
  - `packages/deid/src/nrrd.ts:179-192`: gzip, text, hex and bzip2 payloads are copied whole, so text appended after the data survives with `changes=[]`; `nrrd.ts:197`: field values are never validated (`units`, `space units`, free text after `type`, `dimension`).
  - `packages/deid/src/jpeg.ts:64-65`: JPGn (0xF0–0xFD) and reserved markers, and APP14 or APP2 bodies, are kept whole.
  - PNG: the iCCP profile name, and data after the zlib stream inside IDAT, are kept.
  - Clean Descriptors scrubs only exact words.
- **L4, verified:**
  - `packages/cornerstone/src/volumeFile.ts:404`: `readLabelmap` runs on the main thread; a gzip bomb (1 MB inflating to 1 GiB, peak 2.4 GB) crashes every reviewer's tab;
  - `packages/deid/src/bytes.ts:26-43`: unbounded inflation in de-identification;
  - dcmjs allocates about 2 GB for a 300-byte DICOM whose element length lies (`readPart10`);
  - SDK: `sdk/python-processor/src/yggdrasil_processor/labelmap.py:258` and `volumes.py:82,92,112-116` inflate and read without bounds (confirmed under `ulimit -v`); `read_labelmap` accepts inf or NaN header values.
- WP-28's follow-up "parse masks off the main thread" is the same fix as the first L4 item and is done here.
- **Unconfirmed 3:** pydicom on hostile compressed DICOM in the TotalSegmentator image; Cornerstone's decode worker on oversized frames.

## Scope

- **NRRD:** decompress gzip payloads, keep exactly the declared voxel bytes, re-compress; parse ascii/text and hex payloads into values and re-serialize them; refuse bzip2 (`DeidError("format")`) unless a vetted decoder exists; re-serialize the header from parsed, validated values (numbers, known enums; free-text fields such as `units` dropped unless they match a unit list). Update arch §3.
- **JPEG:** an allowlist of markers (SOFn, DHT, DQT, DRI, SOS, RSTn, EOI; APP0 JFIF without thumbnail; APP2 ICC only when it parses as an ICC profile; APP14 Adobe truncated to its fixed fields); everything else goes.
- **PNG:** rewrite the iCCP name to a fixed value; drop bytes after the end of the zlib stream in IDAT (inflate to find the end; pixels are not decoded).
- **Clean Descriptors:** match case-insensitively on word boundaries, and show the cleaned values on the review screen so the uploader can check them.
- **Bounds (TypeScript):** inflate with a cap of the declared voxel size plus a small slack, failing beyond it; check DICOM element lengths against the remaining buffer before dcmjs allocates; parse labelmaps and NIfTI/NRRD volumes in workers (the viewer's and the de-identification's), so one bad file fails one worker.
- **Bounds (Python SDK):** `zlib.decompressobj` with `max_length`, shape and size checks before reading `dataobj`, `math.isfinite` on every float header value.
- **Unconfirmed 3:** run pydicom (in the TotalSegmentator image) and Cornerstone's decode worker on a hostile compressed frame (declared huge rows and columns, short data); add size checks or record the observed behaviour as a limit.

## Out of scope

DICOM tag rules (WP-41). New formats (WP-68).

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- `packages/deid` tests reproducing each L3 probe (NRRD comments and fields, `units`/`space units`, gzip with text after the voxels, ascii and hex trailing text, bzip2, CR inside a field; JPEG JPGn, reserved, APP14 and APP2 with text, JFXX thumbnail; PNG iCCP name, data after the zlib stream): the identifying token is absent or the file is refused.
- Bomb tests with small fixtures: a gzip stream that inflates beyond the declared size fails without allocating more than the cap (TypeScript `readLabelmap`, `deidentifyNifti`, NRRD; Python `read_labelmap` and `volumes`), and a DICOM with a lying element length fails before allocation. Python asserts a peak below a bound with `tracemalloc` or `resource`.
- SDK: `read_labelmap` rejects inf and NaN header values.
- E2E: a labelmap whose file is a bomb fails in its worker with an error message, and the workspace stays usable.
- `make check` and `make e2e` (ingest, labelmap, volume) are green.

## Handoff notes

*Written by the session that executes this WP.*
