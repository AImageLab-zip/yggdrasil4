# WP-80 · Italian UI

- **Status:** done-with-followups
- **Phase:** 2 (item 22, [later-phases.md](later-phases.md))
- **Depends on:** WP-107 (translations come last: every other WP is done)
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 22 and the owner's decisions there first)

## Goal

Every message, tour text, email and the landing site (including WP-109's redesign) exist in Italian, with a language switch. It runs last, after every feature WP, so the translation covers the final texts.

## Scope

- An `it` FormatJS catalog covering every message of the web app and its built-in plugins, and every tour text; `pnpm --filter @yggdrasil/web messages` and the catalog tests check that `it` has every ID of `en`.
- A language switch (account menu and sign-in page), remembered per account (server preference like the guide state, WP-77) with the browser language as the default.
- Emails in the recipient's language; the landing site and docs in Italian (Starlight i18n).
- Dates, numbers and units formatted per locale; RTL readiness checks (logical CSS properties) without an RTL language yet.

## Out of scope

Other languages.

## Acceptance

- Catalog tests fail on a missing or stale `it` ID.
- E2E: switching to Italian changes the UI and survives a reload and a second browser of the account; axe passes in Italian on every route of `a11y-routes.spec.ts`.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Glossary (en → it)

Translations follow this list; the `it` catalog, the emails and the landing site use the same words. Voice: short, literal, technical, as in English. The reader is addressed with the informal *tu* (imperative for buttons: *Accedi*, *Carica*, *Annulla*), as in current Italian software; sentences stay impersonal where English is impersonal. Product and format names stay as they are (Yggdrasil, DICOM, NIfTI, YGG1, PRF, WebAuthn, OpenTelemetry).

| English | Italiano | Note |
| --- | --- | --- |
| account | account | m. |
| admin, project admin | amministratore, amministratore del progetto | role name |
| annotation | annotazione | |
| annotator, reader | annotatore, lettore | *reader* as in multi-reader studies |
| archive (verb / noun) | archiviare / archivio | |
| assignment | assegnazione | |
| audit log | registro di audit | |
| browser | browser | |
| catalog (plugins, processors) | catalogo | |
| consensus | consenso | |
| de-identify, de-identification | de-identificare, de-identificazione | not *anonimizzare* |
| device, trusted device | dispositivo, dispositivo attendibile | |
| draft, device draft | bozza, bozza sul dispositivo | |
| export (noun / verb), export worker | esportazione / esportare, worker di esportazione | |
| guide, tour, walkthrough | guida, tour, percorso guidato | |
| invitation | invito | |
| job | job | m., invariable |
| keyboard keys | printed English names (Shift, Ctrl, Alt, Esc, Tab, Enter, Delete, Page Up) | the space bar is *Spazio* |
| operator (of the installation) | gestore | a processor's operator: *operatore* |
| region grow | Accresci | *Accresci regione* for the task mode |
| region tasks | attività per regione | |
| site (multi-centre) | centro | |
| slide (pathology) | vetrino | *tile* stays *tile* |
| timepoint, baseline | punto temporale, basale | |
| viewer (project role) | osservatore | the image viewer is *visualizzatore* |
| CT, MR(I) | TC, RM | Italian clinical abbreviations |
| key, project key, key epoch | chiave, chiave del progetto, epoca della chiave | |
| label, label map | etichetta, mappa di etichette | |
| Lock / Unlock (keys) | Blocca / Sblocca | |
| manifest | manifest | m., invariable: *il manifest* |
| measurement | misura | |
| member | membro | |
| modality | modalità | |
| passkey | passkey | f., invariable: *la passkey* |
| patient, pseudonym | paziente, pseudonimo | |
| plugin | plugin | m., invariable |
| processor | processore | an algorithm service (SDK: *SDK dei processori*) |
| proposal | proposta | |
| quota | quota | |
| recovery code | codice di recupero | |
| request (project request) | richiesta | |
| review (verb / noun), reviewer | revisionare / revisione, revisore | |
| safety code | codice di sicurezza | |
| series, study | serie, studio | |
| session | sessione | |
| setup (wizard) | configurazione | *procedura guidata* for wizard |
| sign in / sign out | accedi / esci; accesso | |
| signature, sign (a change) | firma, firmare | |
| slice | slice | f., as in Italian radiology software |
| snapshot | snapshot | m., invariable |
| statistics | statistiche | |
| submit, submitted | invia, inviata/o | the spec §6 status change |
| superadmin | superamministratore | |
| task | attività | f., invariable |
| upload | caricamento / caricare | |
| viewer | visualizzatore | |
| What's new | Novità | |
| window / level | finestra / livello | |
| worklist | worklist | f., term of art in Italian PACS |
| workspace | area di lavoro | |
| zero-knowledge | zero-knowledge | |

## Handoff notes

**What exists**

- **Web app.** `apps/web/src/i18n/it.json` translates all 3,048 messages of `en.json`: app, built-in plugins, viewer shell, Cornerstone viewers and guide tours. `src/i18n/index.ts` holds the locale state (browser default, localStorage `ygg-locale`, `useLocale`, `chooseLocale`, `followAccountLocale`, `selectKey`). `src/i18n/LocaleSwitch.tsx` holds `LocaleSync` (in `App.tsx`), `useChooseLocale` and `LanguageButton`. The switch is a menu item in the account menu (`menu-language`) and a button on the sign-in and request pages (`sign-in-language`, `request-language`, with tour steps). `<html lang>` follows the language. React Aria's `I18nProvider` and react-intl get the same locale, so dates, numbers and plurals format per locale.
- **Checks.** `node scripts/messages.ts check` (in `pnpm test`) fails on an Italian ID that is missing or stale, a message that does not parse, or a translation whose arguments, select keys, `=N` cases or tags differ from the English. `extract` prunes stale Italian IDs and lists the missing ones. `src/i18n/locale.test.ts` covers the locale logic.
- **API.**
  - `users.locale` and `project_requests.locale` (migration 0041; spec §4 updated).
  - `PUT /v1/me/locale` (`SignedIn`, authz gate `me_set_locale`) and `Me.locale`.
  - `locale` is accepted by `POST /v1/auth/otp` and `POST /v1/project-requests`.
  - `ygg_api/i18n.py` holds the locales, the `catalog()` registry, `pick()` and the date formatting. Each email module (OTP, keys notice, request notices and digest, legal notices, request replies, export ready, invitation) keeps an en/it catalog.
  - `YGG_DEFAULT_LOCALE` (default `en`) is in `settings.py`, `deploy/compose.yml` and `.env.example`.
  - `tests/test_i18n.py` checks catalog completeness and fields, the account setting, and that code emails arrive in the right language.
- **Landing.**
  - Starlight i18n: English at the root, Italian under `/it/`.
  - Every docs page and the legal drafts are translated in `src/content/docs/it/`. The legal drafts carry a note that the English version prevails, and use Italian placeholders (`operatorIt`, `termsInForceIt` in `config.ts`).
  - The landing and security pages render from `src/components/LandingPage.astro` and `SecurityPage.astro`, with strings from the typed dictionary `src/i18n.ts`.
  - There is a language link with hreflang alternates.
  - `check-links.ts` checks `<html lang>` and fails when an Italian page links to an English one. The axe sweep covers the `/it/` pages.
- **RTL readiness.** `scripts/check-rtl.ts` runs in `make lint` and in the CI web and landing jobs. The app was already logical. The image-orientation markers in the stack and volume viewers are marked `rtl: physical`.
- **E2E.**
  - `a11y-routes.spec.ts` runs its three axe sweeps in English and in Italian, and checks `<html lang>`.
  - `language.spec.ts` checks that an Italian browser starts in Italian, switching on the sign-in page, and that the account's choice survives a reload and reaches a second browser of the account.

**Decisions**

- Both catalogs are bundled rather than lazy-loaded. A switch needs no fetch, and SRI and the CSP need nothing new.
- The account's choice wins over the browser's, except for a choice made while signed out, which is sent at the next sign-in.
- Requesters, who have no account, get replies in the language of their form (`project_requests.locale`). Invitees with no choice get the inviter's language.
- The Italian legal drafts are full translations, and the English version prevails. `SECURITY.md` (the security policy body) stays English on `/it/security/`, with an Italian introduction.
- Terminology is in the glossary above. The reader is addressed as *tu*. Keyboard keys keep their printed English names, and the space bar is *Spazio*.
- Fixed in passing: three English messages with hyphenated select keys (`assist.status.ended`, `dictation.status.ended`, `dictation.error`) never rendered, because the ICU parser rejects them. They now use `selectKey()`, and the check parses every English message.

**Follow-ups**

- A review of the Italian texts by a native-speaking clinician or researcher. The translation was done in one pass with a glossary.
- The Italian privacy notice and terms need the same DPO and legal review as the English ones.
- The Starlight site-wide `description` cannot be localised, so it stays English. The Italian pages carry their own descriptions.
- Third-party catalog plugins stay English (WP-103).
- New English messages need their Italian in `it.json`: `pnpm test` fails until they have it.

