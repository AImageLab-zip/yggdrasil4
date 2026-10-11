# WP-91 · Signals: ECG and EEG

- **Status:** todo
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

(to fill in)
