# WP-69 · Decode paths and viewer memory

- **Status:** done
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

**What exists**

- **Decode matrix** (`apps/web/e2e/decode-matrix.spec.ts`, fixtures in `apps/web/e2e/matrix.ts`): 36 generated DICOM files (40 × 30, one patient each, `SRC-D01`…), 12 pictures and 8 orientation pictures, uploaded as one folder through the real ingest (`ps3.15-basic` with `clean-descriptors`, `ygg.image2d@1`), each opened in the stack viewer and read back with the new `imageValues([column, row])` hook (decoded samples: grey, or RGB after Cornerstone's colour conversion) against the values the fixture holds (exact for lossless encodings, a tolerance for lossy ones); grey fixtures also check the display direction (MONOCHROME1 inverted), colour ones the displayed RGB. All under `strictCsp` with `instrumentPlaintext`: no Blob, File, object URL, `data:` image, CSP violation or error.
  - Transfer syntaxes: implicit VR LE, explicit LE, explicit BE, deflated, encapsulated uncompressed (.1.98), deflated image frames (.8.1), RLE, lossless JPEG SV1 (.70) and predictor 7 (.57), JPEG-LS lossless and near-lossless (NEAR 2), JPEG 2000 lossless and lossy, HTJ2K lossless (.201), RPCL (.202) and lossy (.203), JPEG XL lossless (.110) and lossy (.112), JPEG Baseline grey (.50), JPEG Extended (.51, an 8-bit SOF1 stream).
  - Photometric interpretations and layouts: MONOCHROME2 at 8 and 16 bits, signed 12-bit, MONOCHROME1, RGB by pixel and by plane, YBR_FULL, native YBR_FULL_422, PALETTE COLOR (16-bit entries), RGB in RLE, JPEG Baseline (YBR_FULL_422), JPEG-LS and HTJ2K, YBR_RCT JPEG 2000; multi-frame native, RLE and JPEG-LS (3 frames).
  - Pictures: PNG grey at 1, 2, 4 and 8 bits, grey + alpha, RGB, RGB Adam7, RGBA, palette (2 bits); JPEG grey, colour, progressive. EXIF orientations 1–4 as PNG (`eXIf`) and 5–8 as JPEG (APP1): each marker lands on the side the orientation puts it.
  - The same pictures again in a second page with `ImageDecoder` deleted (`hideImageDecoder` init script, the feature flag the WP named).
  - Encoders: the WASM builds of CharLS, OpenJPEG, OpenJPH, libjpeg-turbo and libjxl run in Node (new `apps/web` dev dependencies `@cornerstonejs/codec-{libjpeg-turbo-8bit,libjxl,openjpeg,openjph}`, versions the loader already pulled in); RLE (PackBits per row) and lossless JPEG (one 5-bit Huffman table for categories 0–16) are written in `matrix.ts`. `synthPng` (`scripts/seed/synthetic.ts`) writes PNGs of any colour type at 8 bits or fewer.
- **Picture fallback** (`packages/cornerstone/src/decode.ts`, `png.ts`, renamed from `png16.ts`): without `ImageDecoder`, PNGs go to `decodePng8` (every colour type and bit depth ≤ 8, to RGBA; then `pixelsFromRgba`) and JPEGs to the DICOM image loader's decode worker task (`decodeTask` with transfer syntax .50, libjpeg-turbo; 1 or 3 components, CMYK refused). `NoImageDecoderError` and the `stackViewer.noDecoder` message are gone.
- **Memory** (`packages/cornerstone/src/loader.ts`): `loadDicom` counts each instance's decoded frames; once every frame is decoded and none is decoding, the pixel data keys leave the naturalized data set (`releasePixels`), the rest stays. A load of a released instance reads it again (`reacquire`). `AssetLoader` (`apps/web/src/data/assets.ts`) no longer caches whole-asset reads (verified or not); range reads still fill the LRU.
- **Patch** (`patches/@cornerstonejs__dicom-image-loader@5.11.4.patch`): `isColorConversionRequired` now recognises native YBR_FULL_422 frames (2 × columns × rows bytes); upstream compared them with a 4:2:0 size, so they were never converted (the matrix found it).
- **Perf spec** reports `memory` (CDP `Runtime.getHeapUsage` after two `HeapProfiler.collectGarbage`: JS heap and ArrayBuffer backing stores) with the volume open.

**Memory, `YGG_PERF=1` on the 512² × 300 CT (150 MiB of DICOM), volume open in MPR:**

| | JS heap | ArrayBuffers | Total |
| --- | --- | --- | --- |
| Before (main) | 76 MiB | 511 MiB | 587 MiB |
| Part 10 released | 76 MiB | 361 MiB | 437 MiB |
| …and whole reads not cached (this PR) | 76 MiB | 210 MiB | 286 MiB |

First view took 19.7 s on the first (cold) run before, 10.1 s on both runs after.

**Verification** (run in this session)

- `make check`: green (pytest 1305 passed, 7 skipped; Vitest including the new `decode.test.ts` (PNG at every bit depth and colour type, Adam7, palette refusals, the JPEG worker path and CMYK refusal) and `release.test.ts` (pixel data dropped after decoding, re-read after eviction; a multi-frame instance kept until its last frame)).
- `CI=1 pnpm --filter @yggdrasil/web exec playwright test e2e/decode-matrix.spec.ts --retries 0`: passed (1.2 min).
- `YGG_PERF=1 … e2e/perf.spec.ts`: the numbers above.
- `CI=1 make e2e`: 136 passed, 3 skipped, 1 flaky (`projects.spec.ts` guides, passed on its retry; the same flake WP-68 recorded, unrelated).

**Deviations and decisions**

- **The JPEG fallback reuses the loader's decode worker** rather than a new worker and WASM wiring: the same libjpeg-turbo build, already bundled and allowed by the CSP. It relies on the worker's internal task name (`dicomImageLoader` / `decodeTask`), as the loader itself does; re-check on upgrades (the matrix's fallback half fails otherwise).
- **No colour management on the fallback**: stored samples are shown as is (ImageDecoder applies gAMA/iCCP). Palette tRNS and alpha are dropped, as on the canvas path.
- **Whole-asset reads are not cached** (beyond the WP's Part 10 bullet): the LRU held a third copy of each instance. Re-opening a series fetches its ciphertext again from storage (no digest check: the asset is verified).
- **JPEG Extended** is covered by an 8-bit Process 2 stream (SOF1): no 12-bit DCT encoder is at hand; the 12-bit path is the same JS decoder. JPEG XL recompressed JPEG (.111) is not covered.

**Follow-ups**

- 12-bit JPEG Extended and JPEG XL .111 fixtures, if an encoder becomes available.
- Upgrading `@cornerstonejs/dicom-image-loader`: re-make the patch (now two fixes) and run the decode matrix.

**Gotchas**

- dcmjs logs `Invalid vr type ox - using OW` as a console error for implicit-VR pixel data; the matrix ignores that line.
- `setIndex` to the image already shown never renders, so the hook's wait times out: the spec checks `index()` first.
- Upload card texts run the real ID into the next sentence (`SRC-D12Stays on this device…`): match keys with a lookahead, not `\b`.
