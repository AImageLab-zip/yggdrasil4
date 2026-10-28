# Changelog of `@yggdrasil/plugin-api`

## 1.9.0 (28 October 2026)

- **`LabelmapSegmentRef.voxels`** (optional): how many voxels of the mask hold the segment's value, as the host counted them when it saved the mask (contracts 1.44.0). The host passes it to `LabelmapTool.body` and reads it back through `segments`; a type keeps it in its body so statistics read each label's volume without reading the mask. Types that leave it out still work: their masks are read.

## 1.8.0 (27 October 2026)

- **`AnnotationTypePlugin.display`** (optional, `DisplayProps`): a type's answer as text, read only. The task panel shows it outside annotation mode, and to members who cannot answer, under the field's name ("No answer" when there is none), in place of the disabled `input`; types without one are still shown with their `input`, disabled. The built-in single and multiple choice, yes/no, ordinal scale, number, free text, ontology term and attachment types declare theirs (attachments keep their download buttons).

## 1.7.0 (26 October 2026)

- **`AnnotationServices.timeAxis`** (`TimeAxisServices`, `TimeAxisPosition`): one service for the open series' time axis, a video player or a waveform viewer: its position (`kind`, `time`, `duration`, and a video's `frame` and `times` or a recording's `selection` and `channels`), kept current (`useTimeAxisPosition`), and `seek({ time })` or `seek({ frame })`. It replaces `media` and `signal`, which the host still provides for plugins built against 1.6 and which are deprecated. `useTimeAxis()` gives the host's time axis, or one made from the older services of a 1.6 host.
- **`parseTimePosition`**: a typed frame number (from 1) or timecode (`1:02.5`, `62.5s`) as a frame or a time.
- New built-in type `ygg.temporal.phases@1` (contracts 1.40.0): consecutive phases of a video or a recording, with the video player's and the waveform viewer's timeline.

## 1.6.0 (25 October 2026)

- **`AnnotationTypePlugin.extent`** (optional): how large an annotation is, as a kind (`volume`, `area`, `length`, `duration`, `count`, `characters`) and, unless the host measures it (masks by their voxels, shapes by their selectors), `of(body, config)`: the body's extent per label with its unit. The statistics page sums and compares it per label.
- **`AnnotationTypePlugin.compare`** (optional): how two readers' annotations of one target are compared pair by pair, by `overlap` (Dice and IoU; temporal IoU of intervals) or by `distance` (the symmetric mean distance between matched positions), with `of(a, b, config)` per label unless the host compares (masks, shapes). Types compared on a scale keep `agreement`.
- **Helpers** `rangeExtents`, `rangeOverlaps` and `positionDistances` (`LabelledRange`, `LabelledPosition`) for types whose bodies hold runs or marked positions.
- Every built-in type declares its extent and comparison where it has one; the template plugin declares its extent.

## 1.5.0 (18 October 2026)

- **Withdrawn built-in types** (contracts 1.31.0's relations): `pluginRuleProblems` takes the project's latest published manifest as an optional `previous`; a task or clinical form field it already had with the same ID and type keeps a built-in type withdrawn since, and a new one is refused (`unknown-plugin`). `keepsWithdrawnType` tells the host's wizard which items are so kept.

## 1.4.0 (17 October 2026)

- **`AnnotationTypePlugin.description`**, **`example`** and **`helpIds`** (all optional): what a task of the type records and an example of when to use it, in English, which the wizard shows in its "Add task" picker and task editor; `helpIds` names the host catalog messages that translate them (built-in types). Types built against earlier versions have none and are listed by name, as before.

## 1.3.0 (17 October 2026)

- **`ModalityPlugin.layoutsFor`** (optional): the layouts that can show a series of the given assets. The viewer shell's layout switch offers only those and falls back to the first when the manifest's layout is not among them. The built-in volume plugin leaves out `stack` for NIfTI and NRRD series, which the stack viewer cannot show.

## 1.2.0 (15 October 2026)

- **`ScanResult.rejected[].detail`** (optional): what the plugin's reader said about a file it leaves out, in English, for the host's logs. The web app logs each left-out file with it, and the `ygg` command line prints it next to the reason; the built-in plugins give it whenever reading a file threw, and mark an error that is not a de-identification error `unexpected` (a defect, or a read that failed).

## 1.1.0 (14 October 2026)

- **`ModalityPlugin.previewSamples`** (optional): synthetic sample series the wizard's workspace preview shows for the plugin's entries (`PreviewSequence`, `PreviewSeries`, `PreviewAsset`). The built-in volume, 2D image, mesh and signal plugins declare theirs; the preview had samples for volumes and 2D images only, chosen by the host.

## 1.0.0 (14 October 2026)

The first versioned release: the contract the built-in plugins have used since Phase 1, plus what catalog plugins need.

- **Host contract:** `PLUGIN_API_VERSION`, `PluginHost` and `PluginFactory` (in `./author`, as they name the design system's types) (React, the JSX runtime, React Intl, `@yggdrasil/ui`, this package's runtime), `PluginFactory`, `PluginContribution`, `apiCompatible`, `contributionProblems`, `schemaCheck` (a `SchemaCheck` from a function, as no schema compiles at runtime).
- **Authoring kit:** `@yggdrasil/plugin-api/author` (`definePlugin`, `host`) and `@yggdrasil/plugin-api/jsx-runtime`; `@yggdrasil/plugin-api/ingest` for ingest workers.
- **`AnnotationTypePlugin`** gains `modalities` (the built-in modality plugins a third-party type fits at series, asset and region level) and `defaultConfig` (what a new task of the type starts from).
