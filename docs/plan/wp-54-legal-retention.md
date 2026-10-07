# WP-54 · Retention defaults, terms of use and privacy notice drafts

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (3. Legal and retention)
- **Depends on:** after WP-52 and WP-53
- **Spec:** §4 (what the server keeps), §8 (unrecoverable data), §9, §16 (hosting, responsibility, request form, footer), §18 (open: terms of use); `docs/architecture.md` §17

## Goal

The hosted service has retention periods by default, and draft terms of use and a draft privacy notice that the owner can review, linked wherever people sign up or sign in.

## Inputs from earlier WPs

- **Retention mechanism (WP-37):** `apps/api/src/ygg_api/instance/retention.py`, the daily `instance.retention_sweep`; settings `tombstone_retention_days` and `project_request_retention_days` in `apps/api/src/ygg_api/settings.py:73-90` (`YGG_TOMBSTONE_RETENTION_DAYS`, `YGG_PROJECT_REQUEST_RETENTION_DAYS`), both unset by default; lists refuse an `updatedSince` older than the horizon with 410 `sync-expired` and the web index starts over. Compose passes both; `.env.example` and the install guide document them. WP-37 recorded "retention defaults are off" as a decision for the owner.
- **Owner's decisions (Phase 1b):** `YGG_TOMBSTONE_RETENTION_DAYS=90` and `YGG_PROJECT_REQUEST_RETENTION_DAYS=365` by default. Terms of use and privacy notice as standard drafts marked "DRAFT, pending review"; the owner reviews them before the hosted service relies on them, and the privacy notice goes to a DPO.
- **Existing texts:** `apps/landing/src/content/docs/privacy.md` covers the website only and says the service's terms and privacy notice are not published yet; `apps/landing/src/components/SiteFooterLinks.astro` lists Docs, Status, Security policy, Privacy notice and the source. The web app's request form is `apps/web/src/pages/RequestProject.tsx`, sign-in `pages/SignIn.tsx`, the shell footer `shell/Layout.tsx`.
- **Spec tension:** spec §16 says AImageLab "does not currently take on or guarantee formal GDPR roles", and §18 lists "Write the terms of use: data responsibility, best-effort service, no GDPR role guarantee, unrecoverable data". The owner's decision for the privacy notice is that the hosting party acts as **processor** for each project's institution and that a data processing agreement is needed.

## Scope

- **Retention defaults:** set the two defaults in `settings.py` (an explicit `0` or empty value keeps everything, documented); update compose, `.env.example`, the install guide, arch (WP-37's "defaults are off" decision) and the tests that assumed no default.
- **Terms of use** (a docs-site page, `terms.md`, with a visible "DRAFT, pending review" banner):
  - research use only; not a medical device; no clinical or diagnostic use;
  - the uploader and the project's institution are responsible for ethics approval, the lawful basis and de-identification (the platform de-identifies metadata, not pixels);
  - synthetic or public data only until the external cryptography review (G2) has passed;
  - provided as is, on a best-effort basis, with no service level; maintenance announced in advance where possible;
  - quotas set per project at approval;
  - deletion is final, and data is unrecoverable if every admin loses their keys;
  - acceptable use, suspension, changes to the terms, contact;
  - governing law Italy, courts of Modena (marked as a placeholder for review).
- **Privacy notice for the hosted service** (extend `privacy.md` or add a service page; same banner, plus "to be reviewed by the DPO"):
  - roles: the hosting party processes project data on behalf of each project's institution (controller) and needs a data processing agreement with it; state the role for account and request data as a placeholder for the DPO;
  - what is processed: account data (email, sign-in times, sessions, passkey metadata), request-form data, server logs, the plaintext metadata of spec §4; encrypted content the operator cannot read;
  - purposes and legal bases (placeholders where the DPO decides), retention (the defaults above, sessions, logs, backups), recipients (hosting, SMTP provider), EU residency, data subjects' rights and the supervisory authority (Garante), contacts as placeholders, strictly necessary cookies only.
- **Links:** the landing footer, the web app's footer, the request form (next to the responsibility statement; the submit text says that sending accepts the terms) and the sign-in page link both documents. If the instance has no docs site (`YGG_SITE_URL` unset), the web app shows the texts itself or hides the links: choose and record it; any new route goes into the a11y sweep.
- **Spec:** update §16 and §18 to the owner's decision (the processor role and the DPA), marking the open item as drafted; say so in the PR for the owner's review.

## Out of scope

Final legal review and removing the draft marks (owner's action). Translations.

## Acceptance

- `test_settings.py`: with no environment values the retention periods are 90 and 365 days; an explicit empty value keeps everything. `test_retention.py` passes with the defaults.
- The landing build and link check pass with the new pages (`make check` runs them); both pages show the draft banner.
- E2E: the footer, the request form and the sign-in page link the terms and the privacy notice, and the links resolve (`requests.spec.ts`, `sign-in.spec.ts`); `a11y-routes.spec.ts` covers any new route.
- `make check` and `make e2e` are green; the PR lists the placeholders the owner and the DPO must fill.

## Handoff notes

**What exists**

- **Retention defaults** (`apps/api/src/ygg_api/settings.py`): `tombstone_retention_days=90`, `project_request_retention_days=365` (owner's decision 4). `0`, or the variable **set to an empty value**, keeps everything (both read as `None`, as the code already handled). Every other setting treats an empty variable as unset (`env_ignore_empty`), so `_RetentionOff` (a settings source ranked above the environment) looks for a present-but-empty `YGG_*_RETENTION_DAYS` in the environment, then in the `.env` files (`python-dotenv`, now a declared dependency), and turns it into `0`. A tombstone period of 1 is refused (the sync horizon is one day inside it). `deploy/compose.yml` passes `${VAR-90}` / `${VAR-365}` (no colon: unset takes the default, set-but-empty keeps everything). `.env.example`, the install guide and arch §5/§7 say so; WP-37's "defaults are off" is superseded.
- **Legal texts** (landing site): `apps/landing/src/content/docs/terms.md` (`/terms/`) and `privacy.md` (`/privacy/`, now the hosted service's notice plus the website's former text). Both carry a Starlight `banner` with `<strong data-legal-draft>DRAFT, pending review…</strong>` and a caution aside; `scripts/check-links.ts` fails if either page lacks the banner. Footer (`SiteFooterLinks.astro`) and the docs sidebar list "Terms of use".
- **Links in the web app:** new setting `YGG_SITE_URL` on the API (compose passes the one Caddy gets); `GET /v1/instance` returns `termsUrl` and `privacyUrl` (`${site}/terms/`, `/privacy/`) or null. `apps/web/src/shell/LegalLinks.tsx`: `useLegalLinks()`, `LegalLink` (new tab, sr-only "(opens in a new tab)", `data-guide="legal-terms|legal-privacy"`), `LegalLinks` (a `nav` "Legal", `data-guide="legal-links"`) in the signed-in footer (`shell/Layout.tsx`), the sign-in footer and the request page's footer. The request form's responsibility box (`data-guide="request-responsibility"`) now says the operator hosts the data on the institution's behalf, and adds `data-guide="request-terms"`: "Sending this request accepts the terms of use. The privacy notice says …" (`request.acceptTerms`, the first rich-text message: `defineMessage<{ terms: MessageTag; privacy: MessageTag }>`).
- **Decision (recorded in arch §10, legal texts):** with no landing site (`YGG_SITE_URL` unset) the app **hides** the links rather than showing copies: the web build is host-independent, the texts are the operator's, and a catalog copy would drift. No new web route.
- **Spec:** §16 (GDPR roles: institution controller, hosting party processor under a DPA; retention defaults; footer and app links), §18 (decision table; the terms-of-use item ticked as drafted, pending review).
- **E2E:** Playwright now also starts the landing site (`astro dev --ignore-lock` on 127.0.0.1:4380, `SITE_URL` in `e2e/env.ts`, `YGG_SITE_URL` in `apiEnv`). `expectLegalLinks(scope)` (helpers) checks the hrefs, the new tab and that each page answers 200 with its title and the draft banner. `sign-in.spec.ts` (new test: the sign-in page's links, following one opens the terms in a new tab; the first test checks the signed-in footer), `requests.spec.ts` (the form's acceptance line and its links, the request page's footer; the no-requests test also expects no legal links when the instance names none). `e2e-prod/csp.spec.ts`: `/terms/` among the landing pages; the request form's terms link points at the smoke site.

**Placeholders the owner and the DPO must fill** (all marked `[PLACEHOLDER…]` in the two pages)

- Terms: the service's address; the operator's legal name, address and registration details; the DPA template reference; where the G2 pass is announced; how to close an account; the liability clause; the notice period for changes; governing law Italy and courts of Modena (kept as a placeholder for review); contact email; effective date.
- Privacy notice: the service's address; operator identity and contact; the DPO; the operator's role for account, sign-in and request data; legal bases (account, requests, security); how long unused accounts are kept and how to ask for deletion; audit-log retention; server-log retention (service and website); backup retention; the hosting provider; the SMTP provider; confirmation of no transfers outside the EU/EEA; effective date.

**Verification** (this session)

- `make check`: green (pytest 1086 passed, 6 skipped; web 372 + messages check; landing build and link check "521 checked in 10 pages, none broken", including the draft-banner check; the other suites green). Landing `pnpm a11y`: 10 pages × 3 variants, no violations; `astro check` clean.
- New API tests: `test_settings.py` (defaults 90 and 365 with no environment; `""`, `" "` and `"0"` keep everything; an empty value in `.env` keeps everything and the environment wins over the file both ways; 1 day refused), `test_retention.py` now runs both sweeps with the fixture's default settings (a month-old tombstone kept at 90 days; 400-day-old requests purged at 365), `test_requests_users.py` (`termsUrl`/`privacyUrl` from `YGG_SITE_URL`, null without it).
- The first `make check` run failed `test_data.py::test_deleting_a_patient_tombstones_everything_below` (its `updatedSince=2000-01-01` now gets 410 `sync-expired` under the default horizon, as designed); it and the opt-in `test_perf.py` now sync from inside the horizon (`YGG_PERF=1` run: passed).
- `make e2e`: **107 passed, 2 skipped** (opt-in), with the landing site started by Playwright; `sign-in.spec.ts` and `requests.spec.ts` also run alone (10 passed).
- Not run locally: `make smoke` (the `e2e-prod/csp.spec.ts` additions run in CI's deploy job).

**Deviations**

- The privacy notice extends `privacy.md` (one URL for the footer, sign-in and the request form) instead of adding a service page; the website section is kept as it was.
- The request form's responsibility statement no longer says the operator "does not take on formal GDPR roles" (the owner's processor decision); it says the operator hosts the data on the institution's behalf.
- The terms and the notice mention export archives (readable on the server until they expire) although export arrives with WP-54b–g; WP-54g revisits the legal texts.

**Follow-ups**

- Owner: review both drafts (privacy notice with a DPO), fill the placeholders, remove the banners (and the check in `apps/landing/scripts/check-links.ts`) and the caution asides.
- An operator whose legal texts live elsewhere than its landing site cannot point the app at them (no `YGG_TERMS_URL` / `YGG_PRIVACY_URL` overrides); add them if needed.
- The terms promise that admins are told before a project ends and that terms changes are announced by email: no feature sends those notices yet; until one does, the operator sends them by hand.

**Gotchas**

- Astro 7's `astro dev` detaches into the background when it detects a coding agent, which Playwright reads as "exited early" and leaves an orphan on the port; `--ignore-lock` turns that off (the E2E config uses it). Stop a stray one with `pnpm --filter @yggdrasil/landing exec astro dev stop` or by killing the process on 4380.
- `YGG_TOMBSTONE_RETENTION_DAYS=` (empty) now means "keep for good", not "default": compose uses `${VAR-90}`, never `${VAR:-}`, for these two.
