# Implementation plan

Yggdrasil 4 is built in **work packages (WPs)**. Each WP is sized for **one context-clean Claude Code session**. A session reads:

- `CLAUDE.md`;
- this file;
- `docs/architecture.md`;
- its own WP file;
- the spec sections that WP cites.

It then implements, verifies and records handoff notes for the next session. Start a session with `/wp` (next available WP) or `/wp NN`.

## Phases and gates

The phases follow spec §18.

```
Phase 0 Foundations ─▶ G1 specs v1 frozen + re-plan ─▶ Phase 1 MVP ─▶ Phase 1b pre-G2 hardening ─▶ G2 external crypto review ─▶ Phase 2 (feature complete) ─▶ G3 ─▶ Phase 3
```

- **Phase 0:** contracts, the YGG1 crypto format, API, auth, design system, projects and storage, plus the Cornerstone3D loader spike. Its WP files are written in full detail.
- **G1:** a planning-only session. It freezes the contracts (tag `specs-v1.0.0`) and **re-validates every Phase 1 WP file** against what Phase 0 actually produced.
- **Phase 1:** the MVP in spec §18. G1 re-planned its WP files against what Phase 0 produced; each lists the inputs it inherits from earlier WPs.
- **Phase 1b:** fixes the findings of the internal security review (`docs/security/internal-review-2026-10.md`), makes annotation work autosave everywhere, drafts the legal texts, and closes the Phase 1 follow-ups, before the G2 package is sent.
- **G2:** real patient data waits for an external cryptography review. Before G2, use only public or synthetic data.
- **Phase 2/3:** epics in [later-phases.md](later-phases.md), broken into WPs when reached.

## Status

Status values:

- `todo`: not started.
- `in-progress`: a session is working on it.
- `partial`: stopped part-way; the handoff notes list exactly what remains.
- `done`: complete.
- `done-with-followups`: dependents may start; the follow-ups are listed in the handoff notes.

Update this table in the same PR as the work.

### Phase 0 — Foundations

| WP | Title | Depends on | Status |
| --- | --- | --- | --- |
| [00](wp-00-bootstrap.md) | Bootstrap and plan | — | done |
| [01](wp-01-contracts.md) | Contracts v1 | 00 | done-with-followups |
| [02](wp-02-ygg1-container.md) | YGG1 container and sealing | 00 | done-with-followups |
| [03](wp-03-ygg1-keys.md) | YGG1 key management | 02 | done-with-followups |
| [04](wp-04-api-foundation.md) | API foundation | 00 | done |
| [05](wp-05-auth-backend.md) | Auth and identity backend | 04 | done-with-followups |
| [06](wp-06-design-system.md) | Design system core | 00 | done-with-followups |
| [07](wp-07-web-shell.md) | Web shell and sign-in | 05, 06 | done-with-followups |
| [08](wp-08-crypto-worker.md) | Crypto worker and key unlock | 03, 07 | done-with-followups |
| [09](wp-09-projects-backend.md) | Projects, manifests, authorization, audit | 01, 03, 05 | done-with-followups |
| [10](wp-10-members-backend.md) | Members, invitations, key epochs | 09 | done-with-followups |
| [11](wp-11-storage-backend.md) | Data hierarchy, encrypted storage, seed | 10 | done-with-followups |
| [12](wp-12-cs3d-spike.md) | Cornerstone3D loader spike | 02 | done-with-followups |
| [G1](g1-gate.md) | Gate: specs v1 frozen, Phase 1 re-plan | 01, 02, 03, 11, 12 | done |

### Phase 1 — MVP (re-planned at G1)

| WP | Title | Depends on | Status |
| --- | --- | --- | --- |
| [13](wp-13-plugin-api.md) | Plugin API, catalog and validators | 01 | done-with-followups |
| [13b](wp-13b-field-plugins.md) | Classification and value plugins, field renderer | 06, 13 | done-with-followups |
| [14](wp-14-projects-ui.md) | Projects UI and project keys | 08, 10, 11 | done-with-followups |
| [14b](wp-14b-members-ui.md) | Members UI and key re-share | 14 | done-with-followups |
| [15](wp-15-wizard-basics.md) | Wizard I: basics, members, publish | 13, 14b | done-with-followups |
| [16](wp-16-wizard-structure.md) | Wizard II: structure, modalities, tasks | 13b, 15 | done-with-followups |
| [16b](wp-16b-manifest-edits.md) | Manifest edits after publishing | 16, 19, 25 | done-with-followups |
| [17](wp-17-deid-dicom.md) | De-identification I: DICOM Annex E | 01 | done-with-followups |
| [18](wp-18-deid-other.md) | De-identification II: other formats and risk flags | 17 | done-with-followups |
| [19](wp-19-data-access.md) | Data access layer | 11, 14 | done-with-followups |
| [20](wp-20-viewer-shell.md) | Viewer shell and worklist | 13, 19 | done-with-followups |
| [21](wp-21-upload-orchestrator.md) | Upload orchestrator | 11, 13b, 19 | done-with-followups |
| [22](wp-22-modality-ingest.md) | Modality ingest and review screen | 18, 21 | done-with-followups |
| [23](wp-23-cornerstone-stack.md) | Cornerstone core and stack viewers | 12, 20 | done-with-followups |
| [24](wp-24-volume-viewing.md) | Volume viewing: MPR, crosshairs, hanging protocols | 23 | done-with-followups |
| [25](wp-25-annotation-backend.md) | Annotation backend | 09, 11 | done-with-followups |
| [26](wp-26-task-panel.md) | Task panel and annotation workflow | 13b, 20, 25 | done-with-followups |
| [27](wp-27-geometry.md) | Geometry annotations | 24, 26 | done-with-followups |
| [28](wp-28-labelmap.md) | Labelmap segmentation | 21, 24, 26 | done-with-followups |
| [29](wp-29-processor-api.md) | Processor API I: registration, jobs and leases | 10, 11 | done-with-followups |
| [29b](wp-29b-processor-outputs.md) | Processor API II: logs, uploads and results | 25, 29 | done-with-followups |
| [30](wp-30-processor-sdk.md) | Processor SDK and reference processors | 03, 19, 29b | done-with-followups |
| [31](wp-31-processor-ui.md) | Processor UI and triggers | 16, 22, 26, 29b, 30 | done-with-followups |
| [32](wp-32-superadmin-backend.md) | Superadmin backend I: usage, actions, crypto-shredding | 05, 11, 25, 29 | done-with-followups |
| [32b](wp-32b-requests-users-backend.md) | Superadmin backend II: project requests and users | 05, 10 | done-with-followups |
| [33](wp-33-superadmin-ui.md) | Superadmin console I: projects, health, audit | 07, 32 | done-with-followups |
| [33b](wp-33b-requests-users-ui.md) | Request form, requests inbox and users UI | 15, 32b, 33 | done-with-followups |
| [34](wp-34-guides.md) | In-page guides | 16, 22, 26, 27, 28 | done-with-followups |
| [35](wp-35-landing.md) | Landing page and docs site | 06, 33b | done-with-followups |
| [36](wp-36-deployment.md) | Production deployment | 33, 33b, 35 | done-with-followups |
| [37](wp-37-hardening.md) | MVP hardening and G2 package | all | done-with-followups |

G1 split six WPs that no longer fit one session; the halves carry a `b` suffix so earlier references stay valid. The [G1 handoff notes](g1-gate.md#handoff-notes) list every change.

### Phase 1b — pre-G2 hardening and completion

Planned on 6 October 2026, after Phase 1, from two surveys of `main` at `a308485`: the internal security review ([`docs/security/internal-review-2026-10.md`](../security/internal-review-2026-10.md), findings H1–H2, M1–M10, L1–L23, I1–I4 and eleven unconfirmed items) and the list of open follow-ups and autosave gaps. Every WP file is self-contained: it repeats the evidence (file and line at `a308485`) it needs. The export group (3b, WP-54b to WP-54g) was added later the same day, by the owner's decision 7.

**Decisions by the owner (binding):**

1. **Order:** (1) security fixes, SEC-A (implementation) and SEC-B (YGG1 protocol); (2) autosave and known bugs; (3) retention, terms of use and privacy notice drafts; (3b) export (decision 7); (4) the remaining Phase 1 follow-ups in themed batches. The Phase 2/3 epics ([later-phases.md](later-phases.md)) come after Phase 1b and G2.
2. **Autosave is a product invariant** (`CLAUDE.md`): every answer, shape and stroke autosaves, to an encrypted device draft first and then to the server. There are no Save buttons, ever. Nothing is lost on tab close, crash, going offline, Lock, sign-out or session expiry. The annotation **Submit** stays: it is the spec §6 status change, not a save. The Save buttons that hold local unsaved text (`wizard/BasicsStep.tsx`: title and summary, protocol and notes; `pages/Members.tsx`: two) become autosave too.
3. **SEC-B is fixed before G2**, not documented as a limit: H2, M2, M3 and the unconfirmed "server flips the access mode at registration". This bumps the YGG1 spec and the contracts under the frozen-spec rules (`specs/README.md`): a new version and changelog entry, `make gen`, vectors in both languages, the live interop check, and the threat model and G2 package updated. The contracts release is tagged at the end of SEC-B (WP-50).
4. **Retention defaults:** `YGG_TOMBSTONE_RETENTION_DAYS=90`, `YGG_PROJECT_REQUEST_RETENTION_DAYS=365`.
5. **Terms of use and privacy notice** are standard drafts marked "DRAFT, pending review", which the owner reviews before the hosted service uses them (the privacy notice also goes to a DPO). Both are linked from the footer, the request form and sign-in.
6. **Not planned as WPs** (owner's actions, below): deployment to real infrastructure, the release tag, the G2 reviewers, and the content placeholders.
7. **Export is an asynchronous export job** (decided 6 October 2026; `docs/architecture.md` §18, spec §14, WP-54b to WP-54g). It replaces the Phase 2 in-browser export and `ygg export`:
   - only project admins start one, on a chosen subset (patients, studies, series and assets; tasks and labels; optionally statuses);
   - the admin's browser grants the exact objects' keys to an **export worker** the project registered like a processor (the same signed record, bound grants and trust as WP-46 to WP-49), and the job runs without the browser;
   - the worker is the hosting server's (the operator can see the data while packaging: stated before confirming, and audited; part of the platform and on by default, and the hosted service runs it: owner decision on WP-54f) or run by the institution (the host never holds its keys);
   - the archive is a **plain zip** streamed (ZIP64, multipart, numbered parts) into the `exports/` prefix of the bucket (owner decision on WP-54c), excluded from backups, behind a bearer link `/x/<token>` (token stored as a hash; expiry and revocation checked on every request; redirect to a presigned GET with WP-38's isolation; Range and resume), optionally protected with a code the downloader also gives (owner decision on WP-54f);
   - a fixed expiry (1–30 days, default 7), after which, or on revocation, the files are deleted; every step audited;
   - contents: Yggdrasil Native Export, CSV (optionally Parquet and JSON), NIfTI labelmaps, the dataset card with the AImageLab attribution; the standard formats stay Phase 2 as exporter plugins of the worker.

**Ordering dependencies.** `after NN` in the *Depends on* column is an ordering dependency from decision 1, not a technical one; `/wp` treats it like any other dependency. Within a group, the other entries are the technical dependencies, so sessions in separate worktrees may run WPs of the same group in parallel when those allow it.

**Sizes:** S is under about 30 minutes, M is one session of 30–70 minutes. A WP that grows beyond one session ends `partial` at the split point its file names.

#### 1. Security (SEC-A: implementation findings; SEC-B: YGG1 protocol)

| WP | Title | Depends on | Size | Status |
| --- | --- | --- | --- | --- |
| [38](wp-38-storage-isolation.md) | Storage host isolation, cookie prefix and the JPEG Blob leak (H1, L12, M8, I1) | 37 | M | done |
| [39](wp-39-upload-integrity.md) | Upload integrity: bound presigned PUTs, pending ownership, aborted uploads (M6, L5, L6, L21) | 37 | M | done |
| [40](wp-40-asset-authz.md) | Asset authorization, audit scope and storage lifecycle (M7, M10, sweep gap) | 39 | M | done-with-followups |
| [41](wp-41-deid-dicom-complete.md) | DICOM de-identification completeness and the mapping file (M4, M5, L7) | 37 | M | done-with-followups |
| [42](wp-42-parser-limits.md) | Other formats' residual text and parser limits (L3, L4) | 41 | M | done-with-followups |
| [43](wp-43-key-bundle-protection.md) | Key bundle and session protection (M1, L9, L10, L11) | 38 | M | done-with-followups |
| [44](wp-44-signin-abuse.md) | Sign-in abuse resistance (M9, L2, L13, L14, L15, I4) | 43 | M | done-with-followups |
| [45](wp-45-supply-chain.md) | Supply chain, containers and SRI (L8, L16, L17) | 38 | M | done-with-followups |
| [46](wp-46-ygg1-v1-1.md) | YGG1 v1.1: context binding, grant binding, output signatures; vectors in both languages | 43 | M | done-with-followups |
| [47](wp-47-context-binding.md) | Context binding of member-written data in the web app, API and seed (M2) | 46 | M | done-with-followups |
| [48](wp-48-processor-anchor.md) | Processor trust I: trust anchor, bound grants, access confirmation (H2) | 46, 47 | M | done-with-followups |
| [49](wp-49-processor-outputs-scope.md) | Processor trust II: signed outputs and verified grant scope (M2, M3) | 48 | M | done-with-followups |
| [50](wp-50-protocol-lows-g2.md) | Protocol lows, threat model, G2 package and `specs-v1.1.0` (L1, L18–L20, L22, L23, I2, I3) | 38–49 | M | done-with-followups |

#### 2. Autosave and known bugs

| WP | Title | Depends on | Size | Status |
| --- | --- | --- | --- | --- |
| [51](wp-51-autosave-labelmaps-lock.md) | Autosave I: labelmaps, Lock, sign-out and session expiry | 43; after 50 | M | done-with-followups |
| [52](wp-52-autosave-everything.md) | Autosave II: shapes, numbers, reviews, background sync; no Save buttons | 51 | M | done |
| [53](wp-53-known-bugs.md) | Known bugs: passkey slots, create-only secrets, E2E flake and database | after 50 | S | done-with-followups |

#### 3. Legal and retention

| WP | Title | Depends on | Size | Status |
| --- | --- | --- | --- | --- |
| [54](wp-54-legal-retention.md) | Retention defaults, terms of use and privacy notice drafts | after 52, 53 | M | done-with-followups |

#### 3b. Export (decision 7)

The suffixes keep the later numbers stable. Each WP leaves `main` green on its own; export is visible to users only from WP-54f.

| WP | Title | Depends on | Size | Status |
| --- | --- | --- | --- | --- |
| [54b](wp-54b-export-jobs-api.md) | Export I: contracts, admin-only permission, export workers and export jobs | 38, 39, 48, 49; after 54 | M | done-with-followups |
| [54c](wp-54c-export-links-expiry.md) | Export II: archive parts, links, downloads, expiry, revocation, purge and quotas | 54b | M | done-with-followups |
| [54d](wp-54d-export-worker.md) | Export III: the streaming export worker and the native archive | 54c | M | done-with-followups |
| [54e](wp-54e-export-deployments.md) | Export IV: the hosting server's export worker and institution-run workers | 54d | M | done-with-followups |
| [54f](wp-54f-export-ui.md) | Export V: Export page, selection and grants, export list, link page; E2E and smoke | 54e | M | done-with-followups |
| [54g](wp-54g-export-formats.md) | Export VI: tables, NIfTI labelmaps, the full dataset card, guides and legal texts | 54f | M | done-with-followups |

#### 4. Phase 1 follow-ups (themed batches: annotation, processors, viewer and formats, ingest and de-identification, keys, console, deployment, UX, close-out)

| WP | Title | Depends on | Size | Status |
| --- | --- | --- | --- | --- |
| [55](wp-55-region-tasks.md) | Region-level tasks I: the panel and annotating | 52; after 54g | M | done-with-followups |
| [56](wp-56-region-tasks-review.md) | Region-level tasks II: queue, review, proposals and tour | 55 | M | done-with-followups |
| [57](wp-57-labelmap-2d.md) | 2D labelmaps I: selector, storage and display | 51; after 54g | M | done-with-followups |
| [58](wp-58-labelmap-2d-paint.md) | 2D labelmaps II: painting on the stack viewer | 57 | M | done-with-followups |
| [59](wp-59-shape-editing.md) | Shape editing and accessibility: relabel, holes, single-pointer edits | 52; after 54g | M | done-with-followups |
| [60](wp-60-proposals-3d-shapes.md) | Proposals and 3D shapes in annotate mode; viewer ↔ panel link | 59 | M | done-with-followups |
| [61](wp-61-touch-labelmap-tools.md) | Touch, stylus and labelmap tools | 58 | M | done-with-followups |
| [62](wp-62-manifest-edit-checks.md) | Manifest edit checks and hidden-task drafts | 52; after 54g | M | done-with-followups |
| [63](wp-63-series-geometry.md) | Series geometry for NIfTI and NRRD; SDK volume formats | 42, 49; after 54g | M | done-with-followups |
| [64](wp-64-sdk-robustness.md) | SDK robustness and packaging | 63 | M | done-with-followups |
| [65](wp-65-processor-ui.md) | Processor UI and reference processors | 49; after 54g | M | done-with-followups |
| [66](wp-66-multiframe-volumes.md) | Multi-frame DICOM volumes | 63 | M | done-with-followups |
| [67](wp-67-multivolume-series.md) | Multi-volume series and 4D NIfTI | 66 | M | done-with-followups |
| [68](wp-68-formats.md) | More file formats in the viewer and ingest | 42; after 54g | M | done-with-followups |
| [69](wp-69-decode-memory.md) | Decode paths and viewer memory | 38, 68 | M | done |
| [70](wp-70-ingest-review.md) | Ingest review and grouping | 41; after 54g | M | done-with-followups |
| [71](wp-71-ingest-resume.md) | Ingest cost and resume | 70 | M | done-with-followups |
| [72](wp-72-deid-options.md) | De-identification options: safe private, structured content, graphics | 41; after 54g | M | done-with-followups |
| [73](wp-73-worklist-preview.md) | Worklist form filters, wizard live preview, multi-sequence seed | after 54g | M | done-with-followups |
| [74](wp-74-keys-ux.md) | Keys UX: log-alert recovery, key-change history, index cache | 50; after 54g | M | done-with-followups |
| [75](wp-75-console.md) | Console: request notices, session revocation, scale | 43; after 54g | M | done |
| [76](wp-76-deploy-ci.md) | Deployment and CI: external S3, arm64, digests, restore drill, Deno | 45; after 54g | M | done-with-followups |
| [77](wp-77-ux-polish.md) | UX polish: guide state, upload tour, design-system components | after 54g | S | done-with-followups |
| [78](wp-78-phase-1b-closeout.md) | Phase 1b close-out: docs, README and the G2 revision | 38–77 (54b–54g included) | M | done |

**Phase 1b is complete** (WP-78, 9 October 2026). What it left open is collected in [later-phases.md](later-phases.md) ("After G2"). **Gate G2 passed on 10 October 2026** at `89616cb` (`docs/security/README.md`): the owner had the review carried out by Claude reviewer agents, and its findings were fixed in PRs #101 to #113. The next step is Phase 2. On 10 October 2026 the owner added to Phase 2: parity with Yggdrasil 3 ([y3-parity.md](y3-parity.md), item 20, narrowed on 11 October 2026), the installation's processor catalog (item 21, WP-79) and the Italian UI (item 22, moved from Phase 3).

### Phase 2 — Parity and migration

**Focus: feature completeness** (owner, 11 October 2026). The platform is in full development: work packages build features; releases, deployment and other owner's actions below wait until Phase 2 is done. Phase 2's items and the owner's decisions on them are in [later-phases.md](later-phases.md). Translations come last (WP-80, owner, 11 October 2026). Gate G3 is Phase 2 complete: every WP below `done` or `done-with-followups`. **Phase 3's plugin API and plugin catalog are unified into this list** (WP-103), with the Phase 1b follow-ups (WP-106, WP-107), so the chain builds every planned feature. Institutional SSO, the DICOMweb and FHIR gateway and snapshot DOIs are dropped (owner, 11 October 2026); the Helm chart and the 1.0 release stay in Phase 3, deferred with the other release work. **Processing algorithms are not implemented by WPs** (owner, 11 October 2026): WPs add platform support, descriptors in `processors/` and documentation; the owner implements and activates processors on a GPU machine later.

| WP | Title | Depends on | Size | Status |
| --- | --- | --- | --- | --- |
| [79](wp-79-instance-catalog.md) | Institution name and the installation's processor catalog (item 21) | G2 | M | done |

The rest of Phase 2, in order (one WP per session, `/wp` picks the first available):

| WP | Title | Depends on | Size | Status |
| --- | --- | --- | --- | --- |
| [108](wp-108-email-only-keys.md) | Sign-in by email code only: no recovery codes, start over, device approval (item 14) | 79 | L | done-with-followups |
| [109](wp-109-landing-redesign.md) | Landing page redesign | 108 | M | done-with-followups |
| [81](wp-81-multi-annotator.md) | Multiple annotators per item (item 5) | 109 | L | done-with-followups |
| [82](wp-82-statistics.md) | Dataset and annotation statistics page (item 23) | 81 | M | done-with-followups |
| [83](wp-83-measurements.md) | Measurements, remaining geometry and calibration (item 13, item 20) | 81 | L | done-with-followups |
| [84](wp-84-ontology-relations.md) | Ontology terms, relations and attachments (item 13) | 83 | M | done-with-followups |
| [85](wp-85-photo-transforms.md) | Photo editing: crop, mirror, rotate (item 20) | 83 | S | done-with-followups |
| [86](wp-86-interactive-processors.md) | Interactive processors (click-to-segment) (item 24) | 79 | L | done-with-followups |
| [87](wp-87-video.md) | Video: frame-accurate annotation (item 8) | 83 | L | done-with-followups |
| [88](wp-88-slides.md) | Whole-slide images (item 7, item 20) | 83 | L | done-with-followups |
| [89](wp-89-ultrasound.md) | Ultrasound stills and cine loops (item 9) | 87 | M | done-with-followups |
| [90](wp-90-meshes.md) | Surface meshes (item 10) | 83 | M | done-with-followups |
| [91](wp-91-signals.md) | Signals: ECG and EEG (item 11) | 83 | M | done-with-followups |
| [92](wp-92-voice-captions.md) | Voice captions: live speech-to-text (item 1) | 84, 86 | L | done-with-followups |
| [93](wp-93-privacy-tools.md) | Pixel privacy tools (item 12) | 79 | M | done-with-followups |
| [94](wp-94-thumbnails.md) | Thumbnails and label example images (item 18) | 79 | S | done-with-followups |
| [95](wp-95-annotation-migration.md) | Annotation migration on manifest edits (item 19) | 81 | M | done-with-followups |
| [96](wp-96-snapshots.md) | Dataset snapshots (item 6) | 81 | M | done-with-followups |
| [97](wp-97-standard-exports.md) | Exporter plugin API and standard exports (item 2, item 4) | 81 | L | done-with-followups |
| [98](wp-98-bulk-cli.md) | Bulk upload command line (`ygg`) (item 3) | 79 | M | done-with-followups |
| [100](wp-100-annotation-signatures.md) | Annotation signatures (item 15) | 81 | M | done-with-followups |
| [101](wp-101-observability.md) | Observability (item 16) | 79 | S | done |
| [103](wp-103-plugin-catalog.md) | Plugin API publication and plugin catalog (Phase 3 list: plugin catalog) | 101 | M | done-with-followups |
| [106](wp-106-followups-annotation-viewer.md) | Follow-ups: annotation, viewer and ingest (after-G2 list (later-phases.md): Annotation; Viewer, formats and ingest) | 103 | L | done-with-followups |
| [107](wp-107-followups-platform.md) | Follow-ups: security, storage, export, keys and console (after-G2 list (later-phases.md): Security and the format; Storage and export; Processors; Keys and console) | 106 | L | done-with-followups |
| [80](wp-80-italian-ui.md) | Italian UI, last: every text of the app, emails and landing site (item 22) | 107 | M | done-with-followups |

#### Owner's actions (no WPs)

**Deferred while the platform is in full development** (owner, 11 October 2026): releases, deployment, GitHub billing, PyPI publishing and tags. None blocks a WP.

These need the owner, real infrastructure or third parties, so no session plans them:

- **G2 (passed, 10 October 2026):** reviewed by Claude reviewer agents at the owner's direction; records in `docs/security/` (`g2-pre-review-2026-10.md`, `g2-review-1.md`, `g2-review-2.md`). Owner: tag `89616cb` as `g2-review-1` and `specs-v1.4.0` (and `eadefdb` as `specs-v1.2.0`, a green `main` at or after PR #107 as `specs-v1.3.0` if wanted), archive it and keep the archive's SHA-256 (`docs/security/README.md`, "The revision under review").
- **Terms of use and privacy notice:** the terms of use are reviewed and in force (owner, 10 October 2026), written for **one institution per installation** (spec §16). The software names no operator: UNIMORE's installation builds its web image with these settings in `deploy/.env`: `YGG_OPERATOR="AImageLab, Department of Engineering “Enzo Ferrari”, University of Modena and Reggio Emilia"`, `YGG_OPERATOR_ADDRESS="Via Pietro Vivarelli 10, 41125 Modena, Italy"`, `YGG_OPERATOR_EMAIL=yggdrasil@unimore.it`, `YGG_OPERATOR_COURTS="Modena, Italy"`, `YGG_TERMS_DATE=2026-10-10` (released images set none, so their pages are drafts). Still to do: the privacy notice with a DPO (its placeholders, then remove its banner).
- **Deployment:** provider and machine, host names and DNS (with the S3 host on a domain separate from the WebAuthn RP ID, WP-38), ACME contact, SMTP provider and sender, the off-site backup target and schedule.
- **GitHub billing (blocks hosted runners):** GitHub refuses to start hosted jobs for this repository ("recent account payments have failed or your spending limit needs to be increased"). Until it is fixed, `release.yml` and `sdk-release.yml` cannot run. arm64 builds are not needed for now (owner, 11 October 2026); the `arm64` workflow stays in the repository, unrun (WP-76).
- **First release:** push a `vX.Y.Z` tag to run `release.yml`, make the GHCR packages public, set `YGG_SITE_URL`, `YGG_APP_URL` and `YGG_STATUS_URL`, check `cosign verify` and `gh attestation verify`, and compare a local `deploy/reproducible.sh` run (with the release notes' arguments) with the published `<image>.platforms` digests (WP-76); publish the processor SDK to PyPI: set up the trusted publisher and the `pypi` environment, then push an `sdk-vX.Y.Z` tag (`sdk-release.yml`, WP-64).
- **Content placeholders:** partners, sponsors and funders, donation channels, the CITATION.cff authors, a DOI and publications, the brand board (`docs/brand/`), the status page.
- **GitGuardian:** exclude `specs/ygg1/vectors/` in its dashboard.
- **Shared GPU processors:** decided (10 October 2026): AImageLab runs processors on its GPUs only on a custom request per project; its own algorithms become entries of UNIMORE's processor catalog (Phase 2 item 21, WP-79, done). Choose the algorithms to publish first and add their descriptor files (with the image digest and a note) in the console's **Processors** section, and set `YGG_INSTITUTION_NAME="AImageLab, University of Modena and Reggio Emilia"` in UNIMORE's `deploy/.env` (then restart the API and worker).
- **TotalSegmentator on a body CT and a GPU** (optional, WP-65): choose a public abdominal CT to download (an MSD or TCIA case) and a machine with a GPU, then run `e2e/totalsegmentator.spec.ts` as its README says.
- **The hosted service's export worker:** decided (owner, after WP-54f): the hosted service runs the bundled export worker, which is on by default in `deploy/compose.yml`. The terms of use and privacy notice drafts say so (WP-54g: the operator can see exports while they are packaged; the admin is responsible for the exported data and for whom they give the link); still to do: review that text with the drafts, and check that the off-site backups exclude the bucket's `exports/` prefix.

## Session protocol

1. **Orient.**
   - Pick the WP the user named. Otherwise pick the first `todo` or `partial` WP in table order whose dependencies are all `done` or `done-with-followups`.
   - Read the WP file, `docs/architecture.md`, the spec sections it cites, and the **handoff notes of its dependencies**.
   - If those notes contradict the WP file (a renamed module, a moved responsibility, a follow-up handed to you), adjust the scope and say so in your handoff notes.
2. **Prepare.**
   - Run `git switch main && git pull`.
   - Create branch `wp/NN-short-slug`.
   - Run `make setup && make dev-up`.
   - Set the WP to `in-progress` in the table and the WP file.
3. **Implement** the scope.
   - Follow `docs/architecture.md`. If a decision must change, edit it in the same PR with the reason.
   - Keep commits small, each signed off (`git commit -s`), with subjects `wp-NN: …`.
4. **Verify.** `make check` and every acceptance item in the WP file must actually be run and pass. Never report success for a check you did not run.
5. **Hand off.**
   - Fill in the WP's *Handoff notes*: what now exists (key files and modules), commands added, deviations and why, follow-ups, gotchas for the next session.
   - Set the status: `done`, `done-with-followups`, or `partial` with an exact list of what remains.
   - Update `CLAUDE.md` only for new commands or invariants.
6. **Land.**
   - `git push -u origin HEAD`, then `gh pr create` (body: summary, verification, handoff highlights), then `gh pr checks --watch`.
   - When every check is green: `gh pr merge --squash --delete-branch`.
   - If a check fails, fix it and push again. If you cannot fix it, leave the PR open and report why.
   - Never merge a red PR.
7. **Report.** Summarise what was done and how it was verified, and name the next available WP.

If a WP turns out too large, finish a coherent subset that leaves `main` green, mark the WP `partial`, and list the remaining items precisely. The next session continues from there.

## Running sessions in parallel (optional)

The default is one session at a time. To run several at once, give each its own git worktree and branch.

**Safe pairings:**

- 17 (and then 18) any time: it needs only WP-01;
- 13 and 13b alongside 14 and 14b;
- the backend WPs 25, 29, 29b, 32 and 32b alongside the frontend WPs 19–24.

**Watch for conflicts:**

- Alembic migrations: rebase onto `main` and renumber if two branches add one.
- Generated files: rerun `make gen` after a rebase.
- This status table: merge both rows.

## WP file template

Every WP file has the same sections:

- **Header lines:** Status, Phase, Depends on, Spec (sections to read).
- **Goal**
- **Inputs from earlier WPs** (Phase 1 on): handoff facts and follow-ups the WP relies on.
- **Scope**
- **Out of scope**
- **Design notes** (only when the WP fixes decisions beyond `docs/architecture.md`): do not relitigate them.
- **Acceptance:** concrete commands and tests.
- **Handoff notes:** written by the session that executes the WP.
