# WP-07 · Web shell and sign-in

- **Status:** done-with-followups
- **Phase:** 0 — Foundations
- **Depends on:** WP-05, WP-06
- **Spec:** §9, §12 (layout basics, accessibility, languages), §17 (AImageLab attribution, voice); `docs/architecture.md` §6, §10, §13

## Goal

The SPA skeleton: routing, data fetching, i18n, a typed API client, the app layout and email-OTP plus passkey sign-in. It also sets up the Playwright harness that every later UI WP uses.

## Scope

- **Libraries:**
  - TanStack Router (pick code-based or file-based routes and document why) and TanStack Query;
  - the React Aria `I18nProvider`;
  - FormatJS (`react-intl`) with an `en` catalog, plus an extraction check that fails CI on missing or unused message IDs;
  - the `@yggdrasil/ui` styles and fonts.
- **API client:**
  - openapi-fetch on `src/api/schema.d.ts`;
  - middleware that, on a 401, runs a single-flight refresh shared across tabs (Web Locks API) and retries the request once;
  - if the refresh fails, the user goes back to sign-in.
- **Layout:**
  - a top bar, the content area, and a footer with the "Yggdrasil by AImageLab" lockup;
  - an About dialog showing version, licence, credits and a link to the exact source commit (AGPL §13; inject the commit at build time).
- **Sign-in:**
  - email, then a 6-digit code (paste-friendly), then the session;
  - plain error messages for expired codes and too many attempts;
  - sign-out.
- **Passkeys:** register, list and delete (SimpleWebAuthn browser), plus a "Sign in with passkey" button. Superadmins must register a passkey before anything else.
- **Devices page:** list sessions and revoke any of them.
- **Playwright:**
  - config, and a server orchestration that runs the API and the web app against the compose services;
  - a helper that reads the OTP from the Mailpit API;
  - a CDP virtual-authenticator helper;
  - tests for OTP sign-in, sign-out, passkey registration plus passkey sign-in, and revoking another session.
- **CI:** an `e2e` workflow (path-filtered) that runs Playwright with the compose services.

## Out of scope

Identity key generation and unlock (WP-08), and projects (WP-14).

## Design notes

- **Dev URL:** browse to `http://localhost:5173`, because WebAuthn RP IDs cannot be IP addresses.
- **Strings:** no literal user-facing strings in JSX. Every string is a message descriptor.
- **Routing:** code-split by route from the start.

## Acceptance

- Vitest covers the refresh middleware: single-flight across concurrent requests, retry once, failure leads to sign-in.
- The Playwright suite is green locally and in CI.
- axe reports zero violations on the sign-in and devices pages.
- `make check` is green.

## Handoff notes

**What exists** (`apps/web/`)

- **`src/router.tsx`:** code-based TanStack routes (no route generator, no generated file; the tree is small and explicit). Every page is a `lazyRouteComponent` chunk; the shell is in the entry chunk.
  - `/sign-in` (public, `?redirect=` filtered by `safeRedirect`: same-app paths only).
  - The pathless `app` layout guards everything else with `ensureQueryData(meQuery)`: no session → `/sign-in?redirect=…`; `passkeyRequired` → `/passkeys` (the only page a superadmin's OTP session gets).
  - `/` (placeholder "Projects", for WP-14), `/devices`, `/passkeys`. `defaultNotFoundComponent` and `defaultErrorComponent` live in `src/shell/RouteStates.tsx`.
  - Router context is `{ queryClient }`. Route data lives in TanStack Query (`defaultPreloadStaleTime: 0`).
- **`src/api/client.ts`:** the openapi-fetch `api` client on `schema.d.ts`; `unwrap(result)` returns data or throws `ApiError` (`status`, `slug` without the URN prefix, `retryAfterSeconds`); `sessionEvents` fires `ended`.
- **`src/api/authFetch.ts`:** the client's `fetch`. On a 401 outside `/v1/auth/*` it refreshes under the Web Lock `ygg-session-refresh`; a counter in localStorage (`ygg.session.generation`, read when the request starts) lets requests and tabs that waited for someone else's refresh just retry. One retry; a refresh answered 401 fires `onSessionEnded`, other refresh failures keep the session. Vitest: `authFetch.test.ts`.
- **`src/App.tsx`:** `IntlProvider` + React Aria `I18nProvider` + `QueryClientProvider` + `RouterProvider` + the app-wide `ToastRegion` (`src/toasts.ts`). On `ended`, if a user was cached it clears the query cache and `router.invalidate()`s, so the guard redirects; on a cold start the guard alone handles it (no loop).
- **`src/auth/session.ts`:** `meQuery` (null on 401, `staleTime: Infinity`; set it after sign-in), `sessionsQuery`, `passkeysQuery`, `signInWithPasskey()`, `signOut(queryClient)`.
- **Pages:** `pages/SignIn.tsx` (email → 6-digit code; digits-only, paste-friendly, submits itself at 6 digits; resend; passkey button), `pages/Passkeys.tsx` (register with `extensions.prf: {}` so new passkeys can unlock keys in WP-08, optional name, list with "Synced"/"Can unlock keys" badges, delete with a confirm dialog; superadmin mode with "Sign in with the new passkey", which logs out and runs the passkey ceremony), `pages/Devices.tsx` (sessions, revoke others, sign out of this one).
- **`src/shell/`:** `Layout.tsx` (skip link, top bar with logo and account menu, `<main id="content">`, footer with the lockup and About), `AboutDialog.tsx` (version, source commit link, licence, credits).
- **`src/errors.ts`:** `errorMessage(intl, error)`: problem slugs (`otp-invalid`, `rate-limited` with minutes from `Retry-After`, `account-suspended`, `passkey-*`) and WebAuthn errors (`NotAllowedError`, `InvalidStateError`) to catalog sentences.
- **Build info:** `vite.config.ts` defines `__YGG_BUILD__` (`src/build.ts`): `YGG_VERSION` (default `0.0.0-dev`), `YGG_COMMIT` (default `git rev-parse HEAD`) and `YGG_SOURCE_URL` (default the GitHub repository). The About link is `<sourceUrl>/tree/<commit>`.
- **i18n:** `src/i18n/en.json` is extracted from the source by `scripts/messages.ts` (`formatjs extract`). `pnpm test` runs `messages.ts check`: it fails on missing, unused or stale IDs and on IDs that are not explicit and namespaced. react-intl 12 types message values: use `defineMessages` for plain strings and `defineMessage<{ name: string }>(…)` for messages with arguments.
- **Playwright (`e2e/`, `playwright.config.ts`):** the config starts, in order, the API (`e2e/api.sh`: creates the database `ygg_e2e` if needed, migrates, runs uvicorn on 8180), the worker (waits for its "Worker starting" log) and Vite on 5180 (`YGG_WEB_PORT`, `YGG_API_URL`), with the settings in `e2e/env.ts` (web origin `http://localhost:5180`, high per-IP limits). Helpers (`e2e/helpers.ts`): `uniqueEmail`, `createUser(email, {superadmin})` (runs `ygg-admin`), `readOtp(email, after)` (Mailpit API), `addVirtualAuthenticator(page)` (CDP, `hasPrf: true`), `signInWithOtp(page, email)`.
  - Specs: `sign-in.spec.ts` (OTP sign-in/sign-out, redirect back, pasted code with a space, wrong-code error, silent refresh after deleting `ygg_access` with exactly one refresh request), `passkeys.spec.ts` (register + passkey sign-in, delete, superadmin forced registration), `devices.spec.ts` (revoking another context's session sends it to sign-in), `a11y.spec.ts` (axe, WCAG 2.2 A/AA tags, light and dark: sign-in email and code steps, devices, About dialog).
- **API:** `ygg-admin create-user <email>` (`admin.create_account(settings, email, superadmin=False)`, which never demotes); E2E needs it because codes go only to existing accounts.
- **CI:** `.github/workflows/ci-e2e.yml` (path-filtered): `make dev-up`, Playwright Chromium, `make e2e`, report uploaded on failure.

**Commands:** `make e2e` (needs `make dev-up`), `pnpm --filter @yggdrasil/web messages` (also part of `make gen`), `uv run ygg-admin create-user <email>`.

**Verification:** `make check` green. `pnpm --filter @yggdrasil/web test`: 6 refresh-middleware tests (single flight across concurrent requests, another tab's refresh reused, retry once, refused refresh ends the session, transient failure keeps it, auth ceremonies untouched) plus the catalog check. `CI=1 playwright test --repeat-each 3 --retries 0`: 30/30 passed. axe: zero violations on sign-in and devices in both themes.

**Deviations and decisions**

- **Refresh layer:** a custom `fetch` for openapi-fetch rather than an openapi-fetch `Middleware`. It is the same layer with less bookkeeping (no per-request ID map to keep a body clone).
- **"Expired code" and "too many attempts":** the API answers `otp-invalid` for wrong, expired and burnt codes alike (WP-05), so one sentence covers all three and names the 10-minute and 5-attempt limits. Too many requests (429) shows the wait from `Retry-After`.
- **axe excludes `[data-live-announcer]`:** React Aria's hidden live region keeps a pending-button announcement for a few seconds that points at the button's ID; after the email step unmounts, axe flags it as an unnamed `role="img"`.
- **Chrome keeps `Secure` cookies on `http://localhost`** (the WP-05 follow-up): checked by the refresh test.
- **A dev build's commit** is HEAD when Vite starts, even with a dirty tree; release builds must set `YGG_COMMIT` from a clean checkout (WP-36).

**Follow-ups**

- **WP-08:** passkeys registered from now on request PRF (`passkeys.prf` is true with the virtual authenticator). Unlock needs a PRF *evaluation* at sign-in (`extensions.prf.eval`) for passkeys; `signInWithPasskey` in `auth/session.ts` is where to add it. The Passkeys page's delete does not touch key-bundle slots yet.
- **WP-14:** replace `pages/Home.tsx`; add routes to `router.tsx` as lazy chunks under `appRoute`.
- **WP-33:** the superadmin console mounts under the same guard; `me.isSuperadmin` is in `meQuery`.
- **WP-36:** set `YGG_VERSION`, `YGG_COMMIT` and `YGG_SOURCE_URL` at build time; a fork must point `YGG_SOURCE_URL` at its own source (AGPL §13).
- The UI has no `Table` yet; Devices and Passkeys use plain lists. The first WP with tabular data adds `Table` to `packages/ui`.

**Gotchas**

- **No literal strings in JSX** is enforced by review only; Biome has no such rule. The catalog check catches IDs, not literals.
- **`emulateMedia({ colorScheme })` starts colour transitions;** wait for `document.getAnimations()` to finish before axe or screenshots, or contrast is measured mid-transition.
- **Playwright starts `webServer`s in order** and reuses running ones locally (`reuseExistingServer: !CI`). If an old E2E API is still on 8180 with stale code, stop it.
- **Wait for sign-in to finish** before `page.goto`: navigating while the code request is in flight cancels it (`signInWithOtp` waits for the URL to leave `/sign-in`).
- **Mailpit is shared** with development; tests isolate by address (`uniqueEmail`) and `readOtp(email, after)` skips older codes.
