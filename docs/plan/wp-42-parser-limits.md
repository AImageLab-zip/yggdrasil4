# WP-42 · Other formats' residual text and parser limits

- **Status:** done-with-followups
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

**What exists**

- **NRRD** (`packages/deid/src/nrrd.ts`): the header is written again from parsed, checked values (`parseFields`): dimension, type (Teem spellings), block size, encoding, endian, sizes, space or space dimension, space directions, space origin, measurement frame, kinds, centers, spacings, thicknesses, axis mins and maxs, min, max, old min, old max. Unknown enumerations, wrong counts, non-numbers and control characters inside a value (a CR) refuse the file. `units` and `space units` stay only when every entry is on `UNITS`, else they are dropped (an X change). Payloads keep exactly the declared voxels: raw cut out, gzip inflated (bounded) and recompressed, text and hex parsed and written again (a row of the first axis per line; 32 bytes per hex line), text after them dropped as `trailing data`; bzip2 is refused.
- **JPEG** (`jpeg.ts`, `icc.ts`): a marker allowlist. SOFn, DHT, DAC, DQT, DRI, DNL and SOS must hold exactly their fields (`exact`), else the file is refused; APP0 JFIF without thumbnail; APP2 ICC only when the numbered segments join into a profile `isIccProfile` accepts (declared size, `acsp`, zero reserved bytes 100–127, tags inside the profile, every uncovered byte zero); APP14 Adobe cut to its 12 fixed bytes. Everything else is removed and listed (`marker 0xF0`, `TEM`, `APP2 ICC_PROFILE`, `APP14 Adobe trailing data`).
- **PNG** (`png.ts`, `zlib.ts`): IHDR is checked; each image data stream (the IDAT run, each APNG frame's fdAT run) is cut at the end of its zlib stream, found with pako (`inflate`: raw inflation counted against the size IHDR or fcTL implies, never kept), and refused when it inflates past that size; APNG sequence numbers are renumbered when fdAT chunks go; iCCP gets the fixed name `ICC profile` (a D change: `FieldChange.action` now allows D) and stays only when its profile parses as ICC, trailing bytes after its zlib stream dropped. `crc32` is in `bytes.ts`.
- **Clean Descriptors** (`dicom.ts`, `scrubWords`, `addWords`): words are folded (NFKD, combining marks dropped, lowercase), and the runs of letters and of digits inside a word count as words too. A C change on text carries `value` (the cleaned values joined by `\`); `@yggdrasil/ingest` passes it into `AssetChange.value` (`plugin-api`), and the review screen lists the series' cleaned values under "Cleaned text that stays" (`data-guide="upload-review-cleaned"`, `upload.review.cleaned`). They stay on the device.
- **Bounds, TypeScript**: `gunzip(bytes, limit, head)` in `packages/deid/src/bytes.ts` and in `packages/cornerstone/src/volumeFile.ts` stops once the output passes the limit read from the first bytes (declared size plus `INFLATE_SLACK`, 64 KiB; never past `MAX_INFLATED`, 2 GiB). `deidentifyNifti`, NRRD gzip in de-identification and in the viewer, and `readVolumeFile` use it; `readLabelmap` with a target fails with `geometry` from the header before inflating and caps inflation at the target's mask size. `packages/deid/src/part10.ts` (`checkPart10`, called by `readPart10`) walks every element header before dcmjs (lengths against their container, sequences, items, encapsulated fragments, depth ≤ 64) and bounds a deflated data set at 256 MiB (`DEFLATED_LIMIT`).
- **Labelmap worker**: `readLabelmapInWorker` (`@yggdrasil/cornerstone/labelmap`) runs `readLabelmap` in `labelmap.worker.ts`, one worker per mask, buffers transferred both ways; a worker that dies fails with `format`. `LabelmapIo.parse` carries it (tests pass `readLabelmap`). A shown proposal whose mask cannot be read says so (`data-guide="labelmap-proposal-unreadable"`, `WorkspaceLabelmaps.unreadable`). This is WP-28's "parse masks off the main thread" follow-up. Volumes were already read in `volume.worker.ts` and de-identification already runs in the ingest workers.
- **Viewer frames** (`packages/cornerstone/src/loader.ts`): a DICOM frame with a side over `MAX_FRAME_SIDE` (16384) fails before the decode worker sees it.
- **SDK** (`sdk/python-processor`): `read_labelmap` inflates with `zlib.decompressobj` and `max_length` up to what the header (and the target, checked first) declare plus 64 KiB, and refuses non-finite pixdim, vox_offset, scaling, quaternion, offset and srow values. `volumes.aligned` checks the header's shape and affine before reading `dataobj`; DICOM series are parsed from a `BytesIO`, each frame's Rows, Columns, samples and bits are checked against the geometry before `pixel_array`, and decoding errors are `VolumeError`s.
- `PROFILE_VERSION` is **3**. `pako` 2.1.0 (already bundled by dcmjs and the DICOM image loader) is a direct dependency of `@yggdrasil/deid`, typed by `src/pako.d.ts`. `docs/architecture.md` §3, §11 and §12 record all of the above.

**Regression tests, run first on the unfixed code**

- `packages/deid/tests/residual.test.ts` (L3, 18 tests): 14 failed on `main`. NRRD: the planted identifier survived in `units`/`space units`, after a CR in `endian`, inflated after the gzip voxels, after the text values and after the hex bytes; free text after `type` and `dimension` and bzip2 data were accepted. JPEG: a 0xF0 segment, text appended to APP14 Adobe and to APP2 `ICC_PROFILE` survived. PNG: the iCCP name and text after the IDAT zlib stream survived. Clean Descriptors: `ROSSI2024` and `rossì` kept the name, and no cleaned value was returned. Four passed on `main`: real units kept, a valid ICC profile kept, the JFXX thumbnail (already removed as an APPn) and a second gzip member holding text (the test accepts a refusal or clean output, and `main` already gave one).
- `packages/deid/tests/bounds.test.ts` (L4): the NIfTI and NRRD gzip bombs (64 MiB of zeros after a 24-byte volume) were accepted on `main`, inflating all of it; the lying-length DICOM test crashed the Vitest worker (`FATAL ERROR: … JavaScript heap out of memory`). A probe before the test showed dcmjs allocating a 2048 MiB ArrayBuffer for a 226-byte file with an OB or UN element claiming 0x7FFFFFF0 bytes.
- `packages/cornerstone/tests/bounds.test.ts` (6 tests): 5 failed on `main`: `readLabelmap` accepted the bomb with and without a target, a header larger than the target inflated 67,109,216 bytes before failing, and `readVolumeFile` accepted the NIfTI and NRRD bombs.
- `sdk/python-processor/tests/test_bounds.py` (15 tests, `tracemalloc` peaks, bound 16 MiB): 12 failed on `main`: `read_labelmap` accepted the 128 MiB bombs, seven of eight non-finite header values were accepted (an infinite slope was already refused as scaling), the NIfTI shape check peaked at 268,890,825 bytes, the lying DICOM at 2,147,627,137 bytes, and the 30000 × 30000 RLE frame raised pydicom's `RuntimeError` instead of a `VolumeError`.
- E2E (`labelmap.spec.ts`): a new step proposes a mask whose file is 1 GiB of zeros after a header on the series' geometry (about 1 MiB gzipped); showing it reports "The saved mask cannot be read (format)." and the viewer still draws the reader's own mask. The upload step checks the review screen lists `SeriesDescription: PHANTOM X` (Clean Descriptors on `PHANTOM Doe`). These assertions name UI added here, so they were written with the fix.

**Unconfirmed 3, observed**

- pydicom 3.0.2 in `ygg-totalseg:wp30` (gdcm and Pillow decoders), each case in its own process, container limited to 2 GiB: JPEG Baseline whose DICOM header and SOF both declare 30000 × 30000 with a short scan: killed by the OOM killer; RLE Lossless 30000 × 30000 16-bit with a short frame: 1.78 GB peak, then an error; DICOM 30000 × 30000 with a 16 × 16 SOF: error at 71 MB; DICOM 16 × 16 with a 30000 × 30000 SOF: refused by gdcm and by Pillow's own 179-megapixel limit, 72 MB. With this WP's SDK mounted, `load_series` refuses the first three with `VolumeError` before decoding (88 MB peak); the fourth fails in decoding, which now surfaces as a `VolumeError`.
- Cornerstone's decode worker (Chromium, E2E stack, a throwaway spec uploading 1 KB PX instances through the real ingest): a JPEG Baseline instance declaring 30000 × 30000 (DICOM and SOF) made the worker's codec fail within 3 s with an uncaught error (`pageerror: 87224`), and the viewer said "Some images of this series could not be shown."; an uncompressed one declaring 30000 × 30000 16-bit with 512 bytes of pixel data reached `ready` with a WebGL `texImage2D: width or height out of range` warning and no message. The tab survived both. With `MAX_FRAME_SIDE` both fail before decoding with "Some images of this series could not be shown." in under 3 s.

**Verification** (all run in this session)

- `make check`: green (deid 147 tests, cornerstone 52, web 310, ingest 19, pytest 875 passed and 2 skipped, SDK tests included; lint, typecheck, catalog).
- `deno check src/index.ts` (Deno 2.9.7) passes for `@yggdrasil/deid`, and a Deno run of `deidentifyPng` and `deidentifyNrrd` (pako imported through npm resolution) gives the expected output.
- `pnpm --filter @yggdrasil/web exec playwright test e2e/labelmap.spec.ts`: passed, bomb step included.
- Full E2E suite (`CI=1 make e2e`): 61 passed, 2 skipped (perf and landing screenshot), including `ingest.spec.ts`, `labelmap.spec.ts`, `volume.spec.ts`, `upload.spec.ts`, `viewer.spec.ts` and `golden-path.spec.ts`.

**Deviations and decisions**

- **DAC and DNL** stay in the JPEG allowlist (the WP listed SOFn, DHT, DQT, DRI, SOS, RSTn, EOI): arithmetic-coded frames need DAC and a frame of height 0 needs DNL; both are checked for exact size. TEM is dropped.
- **ICC profiles** are checked structurally; the text inside their tags (description, copyright) stays. Only a crafted file would put a name there, and rewriting profiles would need an ICC writer.
- **PNG image data that inflates past IHDR's size** is refused: the extra inflated bytes cannot be removed without re-encoding.
- **Inflation limits** are a declared size plus 64 KiB (dropped as trailing data) and 2 GiB overall; deflated DICOM data sets 256 MiB. Larger gzipped volumes are refused (de-identification) or not shown (viewer); this is a DoS bound, not a privacy choice.
- **Clean Descriptors** now over-removes: a digit run of a removed ID (`4471` of `MRN4471`) is scrubbed wherever it appears in cleaned text. The conformance tests' sample texts became letters only for that reason.
- **The viewer's frame limit** is a side length (16384), not bytes, matching what WebGL can draw.
- `pydicom`'s own decoders were not patched: the SDK checks the DICOM header against the geometry before decoding, so a codestream whose own header lies is bounded by gdcm's and Pillow's checks (observed above).

**Follow-ups**

- A DICOM frame that fails to load in the stack viewer surfaces as an unhandled rejection from Cornerstone's image loading (`pageerror`), while the viewer shows its message; this predates WP-42 (the codec error above was one too).
- A compressed frame whose codestream declares more than the DICOM header (within 16384) is bounded only by the browser codecs' own limits; not probed in the browser.
- A processor that calls pydicom or nibabel itself, instead of `load_series`, gets none of the SDK's bounds.
- WP-50 / WP-78: mark L3, L4 and unconfirmed 3 fixed in the security documents (threat model, G2 package) when they are revised.

**Gotchas**

- pako's high-level `Inflate` restarts on bytes after a zlib stream's end; `zlib.ts` inflates raw (no wrapper) and adds the 4-byte Adler-32 itself, so `strm.avail_in` says where the stream ended.
- Ambient module declarations (`pako.d.ts`, `dcmjs.d.ts`) need a `/// <reference path>` from a module that imports them, or other packages' typechecks of `@yggdrasil/deid` source fail.
- The Vitest worker's heap ran out near 4 GB on the unfixed DICOM probe: a bomb test on unfixed code may crash the worker instead of failing.
