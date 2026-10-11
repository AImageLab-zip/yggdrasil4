# WP-83 · Measurements, remaining geometry and calibration

- **Status:** done-with-followups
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

**What exists now** (architecture §21 is the design record)

- **Contracts (specs 1.7.0, additive):** selectors gain `LineString`, `MultiLineString`, `Ellipse` and `OrientedBox` (2D and 3D); `common/v1` `Quantity` and `Measurements`; nine types `ygg.geometry.{line,polyline,angle,cobb,bidirectional,ellipse,freehand,probe,oriented-box}@1` (label + optional `measurements`, config = labels), and `measurements` on point, box and polygon bodies; `entity-meta-v1` series `calibrations`; `export/native-v1.md` §7 measurement columns. Both modality descriptors list the new types. Payload rule 3 refuses zero or skew axes; types check their positions (`ShapeTool.checkGeometry`: `line-count`, `position-count`).
- **plugin-api:** `GeometryType` widened, `ShapeKind` and `shapeKind()`, `ShapeTool.kind`, `body(label, measurements?)`, `measurements(body)`, `checkGeometry`.
- **Viewers** (`packages/cornerstone`): `shapeKinds.ts` (view shapes, edits and drawing of the new geometries, in selector space), `measure.ts` (lengths, angles, Cobb angles, areas, perimeters, volumes, probes and ROI statistics; scales `spacing`/`calibration`/`pixels`), `ShapeOverlay.tsx` (gestures per kind: click, span, polygon, open line, freehand drag; open lines drawn with a wide hit stroke; a measurement caption beside each shape; measurements passed with `add`/`change`; a new calibration re-measures the reader's own shapes on the image), `Calibration.tsx` (the stack viewer's ruler tool on pictures). `ShapeView` gained `millimetres` and `values` (stack: the decoded image's pixels; volume: the cached volume, every smallest spacing).
- **viewer-shell:** `Shape.kind`/`measurements`, `DrawingTool.kind`, `ShapeSketch` geometry `Line`, `ShapeLayer.add/change(…, measurements)`, `calibration()` and `calibrate()`; `measurementText`/`quantityText`.
- **Web:** `annotate/shapes.ts` keeps measurements in bodies (relabel keeps them); `annotate/calibration.ts` writes a series' calibrations (the next `enc_meta` revision); the workspace offers calibration to members with `data.upload`; tool keys by kind (`TOOL_KEYS`: D, Shift+D, K, Shift+K, J, Y, V, U, Shift+O for the new kinds); the task panel lists each shape's values; the wizard starts every geometry type with one label; guide texts per kind (`guide.task.<kind>`); the statistics page compares ellipses and oriented boxes by their outlines.
- **SDK export worker:** `tables.measurement_columns`/`measurement_values`, new geometries' positions (an ellipse or oriented box as centre + axis ends).

**Verification**

- `make check`: green (lint, typecheck, every Vitest suite, pytest 1617 passed and 8 skipped).
- New unit tests: `packages/cornerstone/tests/measure.test.ts` (each formula, anisotropic spacing, calibration and pixels, ROI statistics on a pixel grid and a plane, probes), `tests/shapeKinds.test.ts` (round trips, perpendicular edits, bidirectional edits, 3D visibility), `plugins/annotation-geometry/tests/types.test.ts` (positions, perpendicular axes, measurements in bodies), SDK `test_measurement_columns_and_new_shapes`, stats `planesOf` of the new geometries.
- `e2e/measurements.spec.ts` (3 tests): on a PNG, each of the nine new types drawn with its key and gesture, measured, autosaved, edited (a line's end moved by two clicks, then nudged), on the server with its measurements, and kept after a reload, with axe; a known-length calibration (25 mm over 50 px) stored in the series' metadata and the shapes re-measured in mm; an export through the bundled worker whose task tables hold each type's values and units.
- `e2e/measurements-volume.spec.ts`: on the CT phantom, a probe in HU, an ellipse's area in mm² and HU statistics, a bidirectional in mm, a box stretched across slices from the coronal view measuring its volume in mm³, kept after a reload.
- `make e2e`: 164 passed, 3 skipped (opt-in). An earlier run failed `shape-editing.spec.ts` (it compared a box's body to `{label}`, which now carries measurements; it reads the label now) and `region-tasks.spec.ts` (d) under load: autosave scenario (d) clicked "Unlock with this device" a second time while the first click was unlocking, and waited for a button that was gone; it now waits for the place after the first click (`e2e/autosave.ts`).

**Deviations and decisions**

- **ROI statistics is a measurement, not a type:** every area kind (box, polygon, freehand, ellipse, oriented box) records mean, SD, min, max and the sample count.
- **A 3D box is the existing box type** stretched across slices in MPR; no new type. Oriented cuboids (three axes) are valid selectors (processors) and show as a fixed section where their third axis runs along the view's normal; no tool draws them.
- **Calibration lives in the series' metadata** (asset metadata is immutable, it shares the content's key) and only members with `data.upload` set it (it changes every reader's values; the series `PATCH` is theirs). No API operation was added, so no authz sweep gate or a11y route changed.
- **Measured values are the reader's client's, kept in the body;** a calibration re-measures only the calibrating reader's shapes on that image.
- **Tool keys are per kind**, no longer per geometry (the shortcut IDs of point, box and polygon are unchanged).

**Follow-ups**

- Other readers' stored values after a calibration change (re-measure on open, or mark them stale).
- Annotators who may not upload cannot calibrate (an owner decision could open it to `annotations.write`).
- Agreement statistics on measured values (ICC on lengths and angles) and a consensus of measurements.
- Volume ROI statistics sample the plane every smallest spacing rather than exact voxels; a drawing tool for oriented cuboids.
- Italian texts of the new messages (WP-80).

**Gotchas**

- `viewShape(selector, plane, pixels, volume, kind)` needs the kind for bidirectional edits (a `MultiLineString` is otherwise edited vertex by vertex, as a Cobb angle).
- Shapes measure nothing until the overlay commits them: a body written by a processor or an older client has no `measurements`, and tables leave those columns empty.
