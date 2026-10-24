# Spike: decrypting loaders for Cornerstone3D

> **Superseded in production by `packages/cornerstone`.** The loaders live there (`docs/architecture.md` §11) and the spike test became `apps/web/e2e/viewer.spec.ts`. The production loaders replaced the spike page; its NIfTI worker, MPR helpers and the NIfTI and MPR test steps are in git history at commit `c0ace70` (`apps/web/spike/`, `apps/web/e2e/cs3d-spike.spec.ts`).

Cornerstone3D 5.11.4 (`@cornerstonejs/core`, `dicom-image-loader`, `metadata`, `utils`), nifti-reader-js 0.8.0, Vite 8, Chromium 1243 (Playwright 1.63).

**Verdict.** Decrypted bytes feed Cornerstone3D without ever becoming a Blob, File or URL, for DICOM (uncompressed and JPEG-LS) and NIfTI, in stack and MPR viewports. WebGL2 rendering is testable in headless CI on SwiftShader. The asset model does not change: **one asset per DICOM instance, one per NIfTI file**.

| Piece | Where |
| --- | --- |
| Spike page (dev-only: the production build's only input is `index.html`) | `apps/web/spike/cs3d.html`, `cs3d.ts` |
| `ygg:` image loader, ranged YGG1 reader | `apps/web/spike/ygg-loader.ts` |
| NIfTI parse worker | `apps/web/spike/nifti.worker.ts` |
| Playwright test | `apps/web/e2e/cs3d-spike.spec.ts` (runs in `make e2e`) |
| Phantoms | `scripts/seed/synthetic.ts`: `ctSeries` (now with `value` and `encoding` options), `orientationPhantom`, `ORIENTATION_PHANTOM` |

## What the test proves

The test encrypts every file with YGG1 (`encryptAsset`, a random object key, epoch 1) and serves the containers through `page.route`, answering only `Range` requests. The page reads the 37-byte header, then one coalesced range per read, and decrypts chunk by chunk with `@yggdrasil/crypto`.

1. **DICOM stack, explicit VR little endian.** A 16-slice CT phantom (`ctSeries` with a test `value`: body 40 HU, a lesion 120 HU in every slice, a 700 HU block in the superior slices only) loads through `ygg:<asset UUID>` image IDs. Grey levels are checked at world positions (`viewport.worldToCanvas`) on slices 0 and 14, with patient right on the screen's left and anterior at the top.
2. **DICOM stack, JPEG-LS lossless.** The same series encoded by the test with CharLS (`@cornerstonejs/codec-charls`, the build the loader decodes with) and encapsulated; same checks. This exercises the decode worker and a WASM codec.
3. **DICOM MPR.** The uncompressed series, instances passed in a shuffled order, as a `cornerstoneStreamingImageVolume` in axial and sagittal orthographic viewports. The block appears only superiorly, superior is up, and slice 2 shows plain tissue: Cornerstone sorts by position, as `specs/geometry/volume-v1.md` §3 requires.
4. **NIfTI MPR and orientation.** `orientationPhantom` defines a body and three cube markers (right, anterior, superior) in RAS millimetres and stores them two ways: an sform with i running right to left (`sform-las`), and a qform with a 180° rotation about x and qfac −1 (`qform-rps`). Both are left-handed index frames. Each marker shows at its LPS position in axial, coronal and sagittal views (and in an axial view of the qform file), with right on the screen's left, anterior at the top in axial and on the left in sagittal, and superior at the top.
5. **Range reads.** Reading 100 plaintext bytes in the second chunk of a 100 KB file requests exactly `bytes=0-36` and that chunk.
6. **No leaks.** An init script wraps `Blob`, `File` and `URL.createObjectURL` and records every Blob or File built from binary parts, every object URL, and every CSP violation (`securitypolicyviolation`). The list stays empty, as do page errors and console errors. The page runs under the CSP below.

The same test also passed against a **production build** of the spike page (`vite build` with `spike/cs3d.html` as input, served by `vite preview` on port 5180): the decode worker, the NIfTI worker and the hashed `charlswasm_decode-*.wasm` loaded from `/assets/`.

## APIs that worked

**DICOM.** Cornerstone 5.11 defaults to the "naturalized" metadata store of `@cornerstonejs/metadata` (dcmjs-based); the dicom-parser metadata provider is deprecated (`init({ useLegacyMetadataProvider: true })`).

```ts
import { imageLoader } from "@cornerstonejs/core";
import { init, prefetchPart10Instance, wadouri } from "@cornerstonejs/dicom-image-loader";

init({ maxWebWorkers: 1 }); // registers the decode worker and the default metadata providers
await prefetchPart10Instance(imageId, part10.buffer); // ArrayBuffer of the decrypted Part 10 file
imageLoader.registerImageLoader("ygg", (imageId, options) => ({
  promise: ensurePrefetched(imageId).then(
    () => wadouri.loadImageFromNaturalizedMetadata(imageId, options).promise,
  ),
}));
```

- `loadImageFromNaturalizedMetadata` works for any scheme once the instance is registered; it only fetches by URL (and fails for `ygg:`) when the metadata is missing.
- Pass an ArrayBuffer of exactly the file's length: a `Uint8Array` is copied (`buffer.slice`) during naturalization.
- Stacks may register lazily from the loader. **Volumes need every instance registered first**: `volumeLoader.createAndCacheVolume` reads each instance's geometry, then `volume.load(callback)` streams pixels through the same loader. Register the streaming loader yourself: `volumeLoader.registerVolumeLoader("cornerstoneStreamingImageVolume", cornerstoneStreamingImageVolumeLoader)`.

**NIfTI.** `@cornerstonejs/nifti-volume-loader` fetches by URL, so it is not used. Instead:

1. Decrypt, then transfer the ArrayBuffer to a module worker (`new Worker(new URL("./nifti.worker.ts", import.meta.url), { type: "module" })`).
2. In the worker: `isCompressed`/`decompress`, `readHeader`, `readImage` (nifti-reader-js); convert the RAS affine to LPS (`specs/geometry/volume-v1.md` §4); transfer the typed array back.
3. `volumeLoader.createLocalVolume(volumeId, { dimensions, spacing, origin, direction, scalarData, metadata })`, then **`volume.invalidate()`** (below), then `viewport.setVolumes([{ volumeId }])`.

`direction` is the i, j and k unit vectors one after the other. Left-handed frames render correctly: the geometry spec's "NIfTI is not re-sorted" rule holds.

**Viewports.** `RenderingEngine.enableElement` with `ViewportType.STACK`, or `ViewportType.ORTHOGRAPHIC` plus `orientation: "axial" | "coronal" | "sagittal"`; `setProperties({ voiRange, interpolationType: InterpolationType.NEAREST })`. Slices move with `setImageIdIndex` (stack) or by shifting the camera's focal point and position along `viewPlaneNormal` (volume). Each viewport draws into its own 2D canvas (`viewport.canvas`), so tests read pixels with `getImageData` after `Events.IMAGE_RENDERED`.

## Pitfalls

**Bundling (Vite).** `apps/web/vite.config.ts` now carries what Cornerstone needs, in dev and in builds:

- vtk.js imports xmlbuilder2 (for its XML readers), which extends Node's `EventEmitter`. Without the `events` package installed, Vite externalizes `events` and the bundle throws "Class extends value undefined" at load. Fix: depend on `events`.
- `@cornerstonejs/dicom-image-loader` must be **excluded** from dependency pre-bundling: it starts its decode worker with `new URL("./decodeImageFrameWorker.js", import.meta.url)`, which pre-bundling breaks (images then never load, silently).
  - Its CommonJS codec entry points then need explicit includes (`"@cornerstonejs/dicom-image-loader > @cornerstonejs/codec-charls/decodewasmjs"`, and the same for libjpeg-turbo, libjxl, openjpeg and openjph); otherwise "does not provide an export named 'default'".
  - `@cornerstonejs/core` and `@cornerstonejs/metadata` must be **included** explicitly, so they are pre-bundled in one pass. Otherwise the excluded loader gets its own copy of the metadata store: `prefetchPart10Instance` writes to one copy, the loader reads the other, and loading fails with "no NATURALIZED cache and unknown scheme ygg".
- Dependencies imported only by workers (`nifti-reader-js` here) must be in `optimizeDeps.include`. Otherwise Vite discovers them when the worker first loads, re-optimizes and **reloads the page**.
- `worker: { format: "es" }`.
- Codec WASM needs no configuration: Vite resolves `new URL("@cornerstonejs/codec-charls/decodewasm", import.meta.url)` in dev and emits the `.wasm` files as hashed assets in builds. `init({ wasmBasePath })` exists if a deployment must serve them elsewhere. The build warns that emscripten's Node branch imports `fs` and `path`; that is harmless.
- **Size.** The spike's main chunk is 3.6 MB minified (1.0 MB gzip): Cornerstone, vtk.js and libsodium. The decode worker is 208 KB. Codec WASM ranges from 145 KB (CharLS) to 1.09 MB (JPEG XL) and is fetched only when a transfer syntax needs it. The viewer must be a lazily loaded chunk.

**Content Security Policy.** The page ran under:

```
default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self';
style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'
```

- No `blob:`, no `data:` workers and no `'unsafe-eval'` are needed.
- `'wasm-unsafe-eval'` is needed wherever libsodium runs. Without it, `ready()` fails with a CompileError on the page (the spike decrypts there; production decrypts in the crypto worker).
- A `<meta>` CSP does not reach workers: a worker's policy comes from the headers of its script response. The crypto worker and the decode worker (codecs) both compile WASM, so the production headers must allow `'wasm-unsafe-eval'` for them.

**Local volumes.**

- **Black viewports** unless `volume.invalidate()` is called after `createLocalVolume`: the texture uploads only frames marked as updated, and nothing marks a local volume's frames.
- **No colon in the volume ID.** `createLocalVolume` names its slices `${volumeId}_slice_${i}`, and the default VOI code treats an image ID with a colon as `scheme:…` and tries to load a slice through a loader ("No image loader found for scheme 'nifti'").
- **Data types:** only `Uint8`, `Int8`, `Uint16`, `Int16` and `Float32` arrays. The worker converts int32 and float64, and applies `scl_slope`/`scl_inter`, into `Float32Array`.

**NIfTI headers.**

- nifti-reader-js's `header.affine` uses the qform when `qform_code > 0` and `sform_code < qform_code`, and the sform otherwise. `specs/geometry/volume-v1.md` §4 says sform whenever `sform_code > 0`. The spike's phantoms set only one code each, so the difference did not arise.
- Production code must read `srow_*` itself and also apply `xyzt_units` (§4.2).
- The spike rejects big-endian and 4D files.
- `.nii.gz` cannot be range-read: the whole asset is downloaded, decrypted and inflated.

**Rendering in CI.**

- Headless Chromium renders WebGL2 through ANGLE on SwiftShader (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) …), SwiftShader driver)`; the test logs the renderer).
- `playwright.config.ts` keeps `--enable-unsafe-swiftshader` (architecture §13): recent Chrome no longer falls back to SwiftShader for WebGL on its own, which matters on GPU-less CI runners. The local run here also passed without the flag.
- Stack and volume viewports map a VOI window slightly differently (253 instead of 255 at its top), so tests compare grey levels within ±5.

**Memory.**

- For DICOM, the naturalized metadata keeps every registered instance's pixel data (the `PixelData` of the parsed file), while the image cache holds the decoded frame and a volume holds its voxels and a GPU texture. Expect two to three plaintext copies of a series in memory.
- `packages/cornerstone` should set `cache.setMaxCacheSize` and drop an instance's naturalized entry once its frames are decoded.
- In the NIfTI path the decrypted file is transferred, not copied, to the worker. `readImage` slices a copy of the voxel block, and that copy is transferred back.

**Not covered** (no MVP need found, or left to the production code below): JPEG 2000/HTJ2K and JPEG baseline (same mechanism as JPEG-LS, other codecs), RLE, multi-frame instances, colour images, NRRD, tools (crosshairs, W/L), and the GPU memory ceiling on large volumes.

## Asset granularity: keep one asset per DICOM instance

- **The loader wants Part 10 files.** `prefetchPart10Instance` takes one instance, as the de-identifier and processors handle them, so no container format inside the asset is needed.
- **Stacks load lazily.** Each slice is fetched and decrypted on demand, in parallel and independently.
- **Uploads stay simple.** Upload and retry happen per file, with no index to rebuild.
- **The overhead is small.** Per asset it is one database row, one presigned URL, and YGG1 framing of 37 bytes plus 16 per 64 KiB chunk. `POST …/assets/downloads` signs up to 1,000 IDs in one call, so a 500-slice CT costs one call plus 500 range GETs (multiplexed when storage is reached over HTTP/2).
- **One cost remains.** An MPR volume can be created only after every instance's metadata is known, so a whole series downloads before MPR shows. That is acceptable for MVP sizes.
- **Later, progressive volumes.** Put per-instance geometry (position, orientation, rows/columns, pixel description) in the asset's `enc_meta`, or in a series-level encrypted object. A volume could then be created before any pixel download (Cornerstone accepts DICOM JSON through `addDicomWebInstance`). This changes no storage model and can come later.
- **Range reads** matter for large single assets: uncompressed NIfTI now, whole-slide images later. They give nothing for per-instance DICOM, which is read whole.
- **Multi-frame and other formats.** A multi-frame DICOM instance is one asset. NIfTI, NRRD, PNG and JPEG are one asset per file.

## What the data access layer must build

- **The reader belongs in the crypto worker.** `EncryptedReader` (`spike/ygg-loader.ts`) runs there: read the 37-byte header, coalesce the chunk spans of a plaintext range into one Range GET, decrypt with `decryptChunk`, and return an exact-length ArrayBuffer by **transfer**.
- **Keys stay in the worker**, for both the `derived` and `sealed` modes. The main thread asks by asset ID and never holds a key; the spike's main-thread key is test material.
- **Operations:** `readAsset(assetId)` and `readRange(assetId, start, end)`.
  - Fetch download URLs in batches.
  - Refresh a URL that has expired (300 s) or answers 403, then retry once.
  - Cap concurrent fetches.
  - Reject a response other than 206, or one of the wrong length.
- **No Blob, File or object URL** on any path. Keep the spike's instrumentation as a regression test.

## What `packages/cornerstone` must build

- **Initialization, once per page:** core `init()`, `dicom-image-loader` `init({ maxWebWorkers })`, the streaming volume loader, and the `ygg:` image loader. The loader maps image IDs to assets and calls the data access layer's `readAsset` before `prefetchPart10Instance`.
- **NIfTI and NRRD:** a worker per `specs/geometry/volume-v1.md` §4–§5 (sform precedence, units), then `createLocalVolume` with a colon-free volume ID and `invalidate()`.
- **The viewer as a lazily imported chunk**, with the Vite settings above. They live in `apps/web/vite.config.ts` and stay there; `nifti-reader-js` moves with the worker.
- **A cache policy** (`setMaxCacheSize`, dropping naturalized pixel data), and NEAREST interpolation at high zoom (spec §12).
- **Tests:** turn `e2e/cs3d-spike.spec.ts` into the production loader test with the same phantoms and leak instrumentation, then delete `apps/web/spike/` and the spike-only dependencies that remain unused.
- **CSP:** the production deployment sets the headers with `'wasm-unsafe-eval'` for the crypto and decode workers, and no `blob:`.
