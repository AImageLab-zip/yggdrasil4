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
Phase 0 Foundations ─▶ G1 specs v1 frozen + re-plan ─▶ Phase 1 MVP ─▶ G2 external crypto review ─▶ Phase 2 ─▶ G3 ─▶ Phase 3
```

- **Phase 0:** contracts, the YGG1 crypto format, API, auth, design system, projects and storage, plus the Cornerstone3D loader spike. Its WP files are written in full detail.
- **G1:** a planning-only session. It freezes the contracts (tag `specs-v1.0.0`) and **re-validates every Phase 1 WP file** against what Phase 0 actually produced.
- **Phase 1:** the MVP in spec §18. G1 re-planned its WP files against what Phase 0 produced; each lists the inputs it inherits from earlier WPs.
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
