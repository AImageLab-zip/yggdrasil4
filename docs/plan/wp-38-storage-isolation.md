# WP-38 · Storage host isolation, cookie prefix and the JPEG Blob leak

- **Status:** todo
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

*Written by the session that executes this WP.*
