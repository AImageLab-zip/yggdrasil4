# WP-83 · Measurements, remaining geometry and calibration

- **Status:** todo
- **Phase:** 2 (item 13, item 20, [later-phases.md](later-phases.md))
- **Depends on:** WP-81
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 13, item 20 and the owner's decisions there first)

## Goal

Readers measure and draw every common 2D/3D shape, with values stored in the annotation.

## Scope

- Annotation types: line, polyline, angle, Cobb angle, ellipse, freehand, bidirectional, probe (value readout, HU on CT), ROI statistics (mean, SD, min, max, area/volume), 3D box and oriented box.
- Measured values with units stored in the annotation payload and exported in tables.
- Known-length calibration of pictures without pixel spacing (mm per pixel), stored per image and used by every measurement (P9).
- Editing, keyboard and touch support like the existing shapes (WP-59, WP-61); wizard task types and previews.

## Out of scope

Ontology terms, relations, attachments (WP-84).

## Acceptance

- E2E per new type: draw, edit, autosave, reload, export value.
- Unit tests of each measurement's math, including calibration and anisotropic spacing.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
