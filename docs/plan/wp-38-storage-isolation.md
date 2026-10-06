# WP-38 · Storage host isolation, cookie prefix and the JPEG Blob leak

- **Status:** done
- **Phase:** 1b — pre-G2 hardening and completion (1. Security, SEC-A)
- **Depends on:** WP-37
- **Spec:** §8 (plaintext only in memory), §9 (sessions); `docs/architecture.md` §4.7, §6, §8, §17
- **Findings:** H1, L12, M8, I1 and unconfirmed item 1 of [`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md)

## Goal

Nothing an uploader puts in the bucket can run as a page on a host that shares a site with the app, session cookies cannot be planted from a sibling host, and decrypted JPEG-Baseline colour pixels never pass through a Blob or a `data:` URL.

## Inputs from earlier WPs

- **H1 (high), verified.** Any member with `data.upload` (or `annotations.write`, for derived assets) can store HTML and serve it from the S3 host:
  - `apps/api/src/ygg_api/storage.py:98-113`: presigned PUT and part URLs sign only `host`; no `ContentType` is signed, and GETs set no `ResponseContentType` or `ResponseContentDisposition`.
  - `apps/api/src/ygg_api/data/assets.py:272-278`: completion checks only the size.
  - `deploy/caddy/Caddyfile:77-85`: the `{$YGG_S3_URL}` site adds only HSTS and nosniff; the upstream Content-Type passes through.
  - `deploy/.env.example:8-11` and the install guide (`apps/landing/src/content/docs/docs/install.mdx`) recommend `YGG_WEBAUTHN_RP_ID=ygg.example.org` with `YGG_S3_URL=https://s3.ygg.example.org`, so the S3 host is a subdomain of the RP ID.
  - Consequences: a page on the S3 host can call `navigator.credentials.get({rpId, extensions: {prf: …}})` with the app's RP ID and the input `"YGG1 passkey-prf"`, which yields exactly the victim's passkey-slot secret (YGG1 §11.3); and it can set `ygg_access`/`ygg_refresh` cookies with `Domain=` the parent (cookie tossing: session swap, login CSRF, cookie bomb).
  - Evidence: a presigned PUT with `Content-Type: text/html` returned 200 and the presigned GET served `text/html` with no Content-Disposition (dev Garage, real `Storage` code); `curl` against the production Caddy image showed only HSTS, nosniff and the upstream type on the S3 vhost; Starlette's `cookie_parser` keeps the last of duplicate cookie names.
- **L12.** `apps/api/src/ygg_api/auth/sessions.py:34-37` (`ygg_access` path `/v1`, `ygg_refresh` path `/v1/auth`) and `:77-80` (`_set_cookie`): no `__Host-` prefix.
- **M8, verified.** `@cornerstonejs/dicom-image-loader@5.11.4`: `decodeImageFrame.js:39-43` sends 8-bit RGB/YBR JPEG Baseline (transfer syntax `1.2.840.10008.1.2.4.50`) to `decodeJPEGBaseline8BitColor.js:20-56`, which does `new Blob([pixelData])` and `img.src = "data:image/jpeg;base64,…"`, on the main thread, reached from `packages/cornerstone/src/loader.ts:117`. The production CSP allows it (`img-src 'self' data:`, `Caddyfile:43`). This breaks the invariant "plaintext never in a Blob" (arch §4.7).
- **I1.** The Vite dev server (`apps/web/vite.config.ts`) sends no CSP or framing headers, so CSP regressions surface only in `make smoke`.
- **Unconfirmed 1:** H1 was not run in a browser (does `credentials.get` with the parent RP ID return PRF results from the S3 host; do script-set Domain cookies coexist with host-only ones?).

## Scope

- **S3 host as an inert download host:**
  - Caddy's S3 site adds `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: attachment`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy` as the app's fetches allow, and overrides `Content-Type` to `application/octet-stream`.
  - `Storage` signs `ContentType=application/octet-stream` into PUTs and part uploads, and sets `ResponseContentType=application/octet-stream` and `ResponseContentDisposition=attachment` on GETs. The web upload client (`apps/web/src/upload/`) and the SDK's uploads send that header; the Garage CORS rules (dev `make dev-up` and production init) allow it.
- **Host layout:** the API refuses to start when the host of `YGG_S3_URL` equals the RP ID or is a subdomain of it (a settings validator with a clear message). `.env.example`, the install guide and `deploy/smoke.sh` use an S3 host on a separate registrable domain (or at least not under the RP ID), and say why.
- **Cookies:** `__Host-` names with `Path=/`, `Secure`, no `Domain` (both cookies; `__Host-` requires `Path=/`). Requests that carry two values for a session cookie name are refused with 401 (parse the raw `Cookie` header; Starlette collapses duplicates). Old cookie names are cleared on the next response. Update every helper that names the cookies (API tests, `apps/web/e2e`, `deploy/smoke.sh`, `apps/web/e2e-prod`).
- **M8:** decode JPEG-Baseline colour frames without a Blob or `data:` URL: route them to the worker codec already shipped (libjpeg-turbo WASM), through the loader's options or a `pnpm patch` of that branch (record which). Remove `data:` from `img-src` in the production CSP after checking nothing else relies on it (the app's icons, fonts and downloads).
- **I1:** the web dev server and the E2E web server send the production CSP and framing headers, with only the relaxations Vite's client needs (listed in a comment). E2E already fails on CSP violations.

## Out of scope

Signing length and checksum into PUTs (WP-39). SRI for workers (WP-45).

## Design notes

- An S3 host under the RP ID is unsafe however the bucket is configured: one stored-XSS bug there reaches the passkeys. The settings check makes the safe layout the only one that starts; it does not try to detect public-suffix subtleties beyond "equal or a subdomain".

## Acceptance

Write each regression test first, run it on the unfixed code and record the failure in the handoff notes.

- `apps/api/tests/test_storage_isolation.py` (real Garage): a PUT through a presigned URL with `Content-Type: text/html` is refused; a presigned GET of any object answers `application/octet-stream` with `Content-Disposition: attachment` (before the fix: 200, then `text/html` with no disposition).
- `test_settings.py`: `YGG_S3_URL=https://s3.ygg.example.org` with `YGG_WEBAUTHN_RP_ID=ygg.example.org` fails validation; `https://ygg-data.example.net` passes.
- `test_sessions.py`: sign-in sets `__Host-ygg_access` and `__Host-ygg_refresh` with `Path=/`, `Secure`, `HttpOnly`, `SameSite=Strict` and no `Domain`; a request with `Cookie` carrying two values for either name gets 401.
- The prod smoke (`apps/web/e2e-prod`, run by `make smoke` and the `deploy` workflow): an object holding `<script>` served from the S3 host comes back as an attachment with the sandbox CSP; a Playwright page that navigates to it runs no script (`document.title` unchanged, no console output) and `document.cookie` is not readable. This settles unconfirmed item 1 for the documented layout; note in the handoff whether a PRF call from that page was attempted and what it returned.
- `packages/cornerstone` Vitest: decoding a JPEG-Baseline 8-bit colour DICOM fixture through the loader path creates no `Blob` and sets no `data:` URL (instrument `Blob` and `Image` as the review's probe did); before the fix it creates one Blob of type `image/jpeg`.
- E2E: a colour JPEG-Baseline DICOM opens in the viewer under the CSP without `data:`, with the golden path's no-Blob, no-CSP-violation assertions.
- `make check`, `make e2e` and `make smoke` are green.

## Handoff notes

**What exists**

- **Inert storage downloads** (H1), `apps/api/src/ygg_api/storage.py`:
  - `presign_put` signs `ContentType=application/octet-stream` (`OBJECT_CONTENT_TYPE`): any other type, or none, fails the signature (Garage: 403 for another value, 400 "signed header `content-type` is not present" without one).
  - `create_multipart_upload` creates the object with that type; the object keeps it whatever its parts send. Part URLs do **not** sign it (deviation below).
  - `presign_get` sets `ResponseContentType=application/octet-stream` and `ResponseContentDisposition=attachment`.
  - Put slots list the header to send: `headers` on the member API's `PutUpload` (OpenAPI, `schema.d.ts` regenerated) and on the processor contract's `PutSlot` (`upload-response-v1` already allowed `headers`), both from `put_headers()`.
  - Clients send it: the web upload client (`apps/web/src/upload/client.ts`, whole objects and parts), the SDK (`client.Storage.put`: the slot's headers, else an octet-stream), the seed (`scripts/seed.ts`) and the E2E helpers (`fresh.ts`).
- **Caddy's S3 site** (`deploy/caddy/Caddyfile`, deferred so it replaces Garage's headers): `Content-Type: application/octet-stream`, `Content-Disposition: attachment`, `Content-Security-Policy: default-src 'none'; sandbox`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`, besides HSTS and nosniff. CORP binds only no-cors loads; the app's CORS fetches upload and view through it in the smoke suite.
- **Host layout:** a `Settings` validator (`_storage_host_outside_the_rp_id`) refuses to start when the host of `presign_endpoint_url` (`YGG_S3_PUBLIC_ENDPOINT_URL`, else `YGG_S3_ENDPOINT_URL`; Compose maps `YGG_S3_URL` to the former) equals `YGG_WEBAUTHN_RP_ID` or is under it (case and a trailing dot ignored). `.env.example`, the install guide, `entrypoint.sh`'s message, `deploy/smoke.sh` (`https://ygg-data.localhost:8443`), `playwright.prod.config.ts` (host resolver) and `ci-deploy.yml` (`/etc/hosts`) use a storage host on its own domain. The guide also says what a replacement for Caddy's S3 site must send.
- **Cookies** (L12), `apps/api/src/ygg_api/auth/cookies.py`: `__Host-ygg_access` and `__Host-ygg_refresh`, HttpOnly, Secure, SameSite=Strict, `Path=/`, no `Domain`. `SessionCookieMiddleware` (inside the hardening middleware) reads the raw `Cookie` headers: a request carrying either name twice gets 401 `duplicate-cookie` and both cookies cleared; a request carrying the old names (`ygg_access` on `/v1`, `ygg_refresh` on `/v1/auth`) gets them expired on its response. The old names no longer authenticate, so existing sessions sign in again once after the upgrade. Every helper that names the cookies follows (API tests, `sign-in.spec.ts`, `scripts/seed/client.ts`; `apps/web/e2e-prod` and `deploy/smoke.sh` name none).
- **JPEG Baseline colour** (M8): `patches/@cornerstonejs__dicom-image-loader@5.11.4.patch` (`pnpm patch`, listed under `patchedDependencies` in `pnpm-workspace.yaml`): 8-bit colour frames of 1.2.840.10008.1.2.4.50 go to the loader's worker codec (libjpeg-turbo), and the frame is marked `RGB` with planar configuration 0 afterwards, since libjpeg-turbo returns interleaved RGB (without that, a `YBR_FULL` frame would be converted twice); `decodeJPEGBaseline8BitColor` is replaced by a function that rejects, so the Blob, FileReader and `data:` code is out of the bundle. The production CSP is `img-src 'self'` (nothing else used `data:` images: the production build's only `data:image` was this path; the mapping file's `data:` link is a download, not an image). The web image copies `patches/`; the web, E2E and deploy workflows run on `patches/**`.
- **Dev and E2E servers send the production headers** (I1): `apps/web/scripts/devHeaders.ts` (Vite plugin, `vite.config.ts`): the CSP and the framing, referrer, isolation and permissions headers on every response. Relaxations: `script-src` lists the hashes of the inline scripts the server has served (React Refresh's preamble), and `connect-src` adds `ws://<host>` for hot reload; the storage origin comes from `YGG_S3_PUBLIC_ENDPOINT_URL`, `YGG_S3_ENDPOINT_URL` or `http://127.0.0.1:3900`. Unit test: `devHeaders.test.ts`.
- **Fixtures:** `COLOUR_JPEG` and `colourJpegDicom()` in `scripts/seed/synthetic.ts` (a 64×48 four-quadrant baseline JPEG made once with Pillow, 4:2:2, wrapped as a YBR_FULL_422 secondary capture; `modality` option). `FreshProject.storeObject()` (`apps/web/e2e/fresh.ts`) stores raw bytes as an asset and returns a presigned download URL. `instrumentPlaintext` (`e2e/viewer.ts`) also records images given a `data:` URL.

**Regression tests, and what they did on the unfixed code**

- `apps/api/tests/test_storage_isolation.py`: a presigned PUT with `text/html` answered **200**; a part with `text/html` answered 200; a presigned GET of an object stored as `text/html` answered **`text/html` with no Content-Disposition**. Now refused (403/400), and every GET is an octet-stream attachment; a multipart upload with `text/html` parts is stored and served as an octet-stream.
- `apps/api/tests/test_settings.py` (new; the WP named it): `https://s3.ygg.example.org` with RP ID `ygg.example.org` (and the same host with a port, uppercase with a trailing dot, deeper subdomains, `localhost`/`localhost`, and the internal endpoint when no public one is set) **started**; now refused. `https://ygg-data.example.net`, `https://s3.example.org`, `https://notygg.example.org` and the dev `127.0.0.1` layout pass.
- `apps/api/tests/test_auth_sessions.py` (the WP's `test_sessions.py`): duplicated `__Host-` cookies (planted first or last, on `/v1/me`, `/v1/auth/refresh` and `/v1/health`, and the same value twice) **were accepted**; now 401 `duplicate-cookie`. Legacy names no longer authenticate and are cleared. The cookie attributes (`__Host-` names, `Path=/`, Secure, HttpOnly, SameSite=Strict, no Domain) are asserted in `test_auth_otp.py::test_sign_in_happy_path_sets_session_cookies`, where the sign-in response is at hand; it failed before.
- `packages/cornerstone/tests/jpegBaseline.test.ts` (jsdom, through `registerYggLoader` and `imageLoader.loadImage`, the worker manager stubbed): before the patch **one Blob of type `image/jpeg` and an `<img>` with `data:image/jpeg;base64,/9j/4AAQS…`**; after it, none, and one decode task for 1.2.840.10008.1.2.4.50.
- `apps/web/e2e/viewer.spec.ts` › "a colour JPEG Baseline DICOM displays under the CSP without a Blob or a data: URL": real ingest (modality PX, `ygg.image2d@1`), the four quadrant colours within 8 of their values, no Blob, File, object URL, `data:` URL, CSP violation or error. Run with the patch removed: **"no image displayed"** (the `data:` image refused by `img-src 'self'`).
- `apps/web/e2e-prod/storage.spec.ts` (smoke): a stored `<script>` page comes back with the inert headers; a browser that opens it gets a download, an `about:blank` page, no console output and no cookies; with the disposition stripped and the type set to `text/html` by a route (a misbehaving intermediary), the sandbox runs no script (title unchanged, no console output), `window.origin` is `null` and `document.cookie` throws SecurityError.
- **Unconfirmed item 1, settled for the documented layout:** a PRF call was attempted. A passkey of the app's RP ID with PRF was registered on the app's page of the smoke stack (virtual authenticator); the same assertion there **returned a PRF output** (the control); from the stored page it was refused: `NotAllowedError: The current origin is an opaque origin and hence not allowed to access 'PublicKeyCredential' objects.` Cookie tossing from the storage host is out of reach on three counts: the storage host is no longer under the RP ID's domain, `__Host-` cookies cannot be set from another host, and the sandboxed page has no cookie access. The old `s3.<rp-id>` layout itself was not run in a browser: the API now refuses to start with it.

**Verification** (all run in this session)

- `make check`: green (lint, typecheck, every Vitest suite: web 303, cornerstone 46, specs 308, crypto 181, …; the landing build and link check, 406 links, none broken; pytest **830 passed, 2 skipped**).
- `make e2e`: **61 passed, 2 skipped** (the opt-in performance spec and the landing screenshot). A first run failed six specs while the dev server's CSP dropped its script hashes on 304 revalidations (a reload served the cached page under a hash-less policy, so React Refresh's preamble was refused); fixed (below) before the full rerun.
- `make smoke`: **18 passed** (images built from this branch); the final `storage.spec.ts` (with the PRF control) passed again on its own (`YGG_SMOKE_BUILD=0 deploy/smoke.sh e2e-prod/storage.spec.ts`, 3 passed).

**Deviations and decisions**

- **Part URLs do not sign `Content-Type`.** The frozen processor contract (`upload-response-v1`) gives multipart parts no headers, so a processor written to it would fail every part. Signing it would add nothing: storage keeps the type the upload was created with (checked against Garage: a part sent as `text/html` leaves the object `application/octet-stream`), and GETs and Caddy override the type anyway. Single PUTs do sign it, and slots list it in `headers`.
- **Duplicate session cookies are refused on every route,** in a middleware, not only where a session is read: one check, before any route sees the request. The 401 clears the host's own cookies; with `__Host-` names a duplicate cannot come from another host at all, so this is a second line.
- **Patch, not loader options:** the loader has no option to route these frames to the worker; the patch is the smallest change (one branch and one file) and is recorded in `docs/architecture.md` §4.7.
- **The dev CSP drops validators on page requests** (`If-None-Match` removed when the request accepts `text/html`) and lists every inline script hash it has served: Chrome applies a 304's CSP header to the cached page, and a 304 has no body to hash.

**Follow-ups**

- Upgrading `@cornerstonejs/dicom-image-loader` means re-making the patch (`pnpm patch`); `jpegBaseline.test.ts` and the colour E2E fail if the Blob path returns.
- A deployment that replaces Caddy's S3 site (external S3, WP-76) must send the same headers; the install guide says so, nothing checks it.

**Gotchas**

- jsdom's `Image` constructor ignores subclasses: instrument `HTMLImageElement.prototype.src` instead (as the Vitest test does).
- `pnpm patch-commit` takes the edit directory itself, not a path inside it; `pnpm install` with the patch entry removed relinks the unpatched copy (both copies stay in `node_modules/.pnpm`).
- Garage answers a presigned PUT without its signed `Content-Type` with 400 `InvalidRequest`, and one with another value with 403.
