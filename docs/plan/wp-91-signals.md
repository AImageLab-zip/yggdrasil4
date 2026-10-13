# WP-91 · Signals: ECG and EEG

- **Status:** done-with-followups
- **Phase:** 2 (item 11, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 11 and the owner's decisions there first)

## Goal

ECG and EEG recordings are uploaded, viewed and annotated.

## Scope

- Formats: DICOM waveform, EDF, WFDB; canvas waveform renderer with channels, gain, time scale; signal intervals and point events as annotations; export.

## Out of scope

Signal processing beyond display filters.

## Acceptance

- E2E: upload a public ECG sample, mark intervals, export.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: done-with-followups** (13 October 2026, one session). DICOM waveforms, EDF/EDF+/BDF files and WFDB records are uploaded (de-identified, nothing converted), drawn by a canvas waveform viewer with channels, gain, paper speed and display filters, annotated with intervals and point events, and exported. `docs/architecture.md` §28 is the design record (deviation 14); contracts **1.17.0**.

### What exists now

- **Contracts 1.17.0** (additive; changelog in `specs/README.md`): `data/entity-meta-v1` asset `signal` (`SignalAssetStructure` = `SignalRecording` | `SignalDataFile`, `SignalChannel`, `SignalFileName`); types `ygg.signal.interval@1` and `ygg.signal.event@1` (`specs/types/`); `native-v1.md` (suffixes, WFDB names, table columns). Fixtures under `entity-meta-v1` and both types.
- **`@yggdrasil/deid/signal`** (`packages/deid/src/signal/`): `edf.ts`, `wfdb.ts`, `dicom.ts` (waveform walker), `source.ts` (`openSignal`, chunked ranged reads), `common.ts` (`UnsupportedSignal`, `SignalWindow`). DICOM de-identification keeps coded channel sources and units (`CODED_SEQUENCES` in `dicom.ts`), `PROFILE_VERSION` 7. Tests `packages/deid/tests/signal.test.ts`.
- **Ingest** (`packages/ingest`): formats `edf` (magic) and `wfdb` (`.hea`, `.dat` by name, paired by the header's file names in the folder), `IngestConfig.seriesPerInstance`, reject codes `signal-format` and `wfdb-data`, a WFDB record as a series of one asset per file; asset meta `signal`. Test `pipeline.test.ts` "signals (WP-91)".
- **Plugin `plugins/modality-signal`** (`ygg.signal@1`, `SIGNAL_INGEST`, layout `waveform` = `SignalViewer`), registered in `apps/web/src/plugins.ts`, the stub ingest worker, `deploy/docker/api.Dockerfile`, `test_manifests.py`, the deid catalog test.
- **Types** `signalInterval`, `signalEvent` in `plugins/annotation-temporal` (`src/signal.tsx` inputs; payload problems `unknown-label`, `end-before-start`, `duplicate-event`, `channels-unordered`); `@yggdrasil/plugin-api` `SignalServices`, `SignalPosition`, `useSignalPosition`, `AnnotationServices.signal`.
- **Viewer** (`packages/cornerstone/src/SignalViewer.tsx`, `waveform.ts`, tests `tests/waveform.test.ts`); `@yggdrasil/viewer-shell` `SignalLayer`, `SignalLayerContext`, `SignalMark`, `SignalTaskLayer`, `SignalCursor`. Shortcuts `signal.*` (← → Shift+← → PageUp/Down Home End Enter Escape Delete = − [ ]). Anchors: `signal-viewer`, `signal-canvas` (`data-channels`, `data-marks`, `data-start`, `data-speed`, `data-gain`, `data-armed`), `signal-tools`, `signal-speed`, `signal-gain`, `signal-filters`, `signal-grid`, `signal-mark`, `signal-arm`, `signal-remove`, `signal-bar`, `signal-position-slider`, `signal-time`, `signal-cursor`, `signal-marks`, `signal-mark-item`; panel `signal-intervals`, `signal-events`, `signal-label`, `signal-position`, `signal-mark-selection`, `signal-mark-cursor`, `signal-interval-list`, `signal-interval`, `signal-event-list`, `signal-event`. Test hook kind `signal` (`clientPoint(time, channel)`, `view()`, `value()`).
- **Web:** `apps/web/src/annotate/signals.ts` (`useWorkspaceSignals`: the layer from the session's slots, viewer changes as answer changes with undo, the cursor store), wired in `pages/Workspace.tsx` and `TaskPanel` (`signal` prop); upload messages `upload.rejectedSignal`, `upload.rejectedWfdb`; guide steps `signal-canvas` (`guide.workspace.signal`), task texts `guide.task.signalInterval`, `guide.task.signalEvent`.
- **SDK export:** `.edf`/`.bdf`/`.hea`/`.dat` suffixes (`job.py`), `native.wfdb_name` and the WFDB path in `export/worker.py`, signal types in `export/tables.py`; test `test_signal_types_columns`.
- **Synthetic data:** `scripts/seed/synthetic.ts` `ECG`, `ecgValue`, `ecgRPeaks`, `ecgWfdb` (format 212 or 16), `EEG`, `eegEdf`, `ECG_LEADS`, `ecgDicom`.
- **E2E** `apps/web/e2e/signal.spec.ts` (the acceptance, 2 tests).
- **Docs:** architecture §28 and deviation 14; later-phases item 11; landing `annotate.md`, `export.mdx`, `specs.mdx`.

### Verification

- `make check`: green.
- `e2e/signal.spec.ts` alone: 2 passed (with the seed project). A WFDB record (format 212, two leads, named after a patient, with PhysioNet's comment lines) uploaded through the real ingest beside a multi-segment header refused with its message; the review lists the header's changes; the stored header is `record 2 360 3600` plus its signal lines with no name, comment, time or date, the signal file byte for byte; the viewer draws both leads (screenshot), axe clean; an interval dragged across the first QRS complex lands within one pixel (12 ms), an event clicked on an R peak and one marked with ← and Enter, autosaved; after a reload all three are back, one removed with Delete; no plaintext Blob or URL, no page errors, production CSP; the export holds `record.hea` and `record.dat` in the series folder and both task tables.
- `CI=1 make e2e`: 179 passed, 3 skipped (opt-in), 1 flaky (`formats.spec.ts` NIfTI pairs, the known load flake, passed on retry).

### Decisions (taken without the owner, as the session's standing guidance asks)

- **Nothing converted at ingest; refuse what is not read** (EDF+D, multi-segment WFDB, WFDB formats 8/310/311/FLAC, skews, µ-law DICOM): `prepare` stays deterministic.
- **One series is one recording**: DICOM waveform instances become a series each; a WFDB record is a series of one asset per file, the header first.
- **WFDB names rewritten** to `record`/`record.dat` (names often identify), which also lets the export write a record WFDB tools open (`record.hea` in the series folder) instead of `{asset id}` names.
- **EDF+ text annotations zeroed** (free text can name people), time-keeping kept; start date and time anonymized to EDF+'s 01.01.85 00.00.00.
- **Coded channel sources and units kept in DICOM waveforms** (the basic profile removes Channel Label; without them leads would be nameless); `PROFILE_VERSION` 7.
- **Marks are answers, not selectors** (deviation 14): bodies hold times in seconds and optional channels, one annotation per reader and series, like video intervals.
- **No risk flag** for recordings; **our own canvas renderer**; display filters (high-pass, low-pass, notch) for drawing only.
- **The acceptance's "public ECG sample"** is reproduced synthetically in PhysioNet's own MIT-BIH layout (format 212): before G2 only public or synthetic data, and the suite runs offline.

### Follow-ups

- EDF+D, WFDB multi-segment records and formats 8, 310, 311, FLAC; DICOM waveforms' other multiplex groups (median beats).
- Import EDF+ annotations and WFDB annotation files (`.atr`) as proposals.
- Other readers' and consensus marks drawn in review mode; statistics (agreement) of signal marks.
- Interval measurements (PR, QRS, QT, heart rate); a minimap of the whole recording; montages for EEG.
- A recording in the seed demo and a wizard preview sample; Italian texts (WP-80).

### Gotchas

- A drag shorter than 4 px is a click (cursor), not an interval: at 25 mm/s that is about 40 ms.
- Keyboard shortcuts go to the focused canvas: after using a toolbar menu, focus the canvas (or click it) before ← → Enter.
- Edge drags call `onChange` per pointer move; `signals.ts` merges a task's changes within 1.5 s into one undo step.

