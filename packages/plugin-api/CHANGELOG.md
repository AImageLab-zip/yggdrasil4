# Changelog of `@yggdrasil/plugin-api`

## 1.3.0 (17 October 2026)

- **`ModalityPlugin.layoutsFor`** (optional): the layouts that can show a series of the given assets. The viewer shell's layout switch offers only those and falls back to the first when the manifest's layout is not among them. The built-in volume plugin leaves out `stack` for NIfTI and NRRD series, which the stack viewer cannot show.

## 1.2.0 (15 October 2026)

- **`ScanResult.rejected[].detail`** (optional): what the plugin's reader said about a file it leaves out, in English, for the host's logs. The web app logs each left-out file with it, and the `ygg` command line prints it next to the reason; the built-in plugins give it whenever reading a file threw, and mark an error that is not a de-identification error `unexpected` (a defect, or a read that failed).

## 1.1.0 (WP-106, 14 October 2026)

- **`ModalityPlugin.previewSamples`** (optional): synthetic sample series the wizard's workspace preview shows for the plugin's entries (`PreviewSequence`, `PreviewSeries`, `PreviewAsset`). The built-in volume, 2D image, mesh and signal plugins declare theirs; the preview had samples for volumes and 2D images only, chosen by the host.

## 1.0.0 (WP-103, 14 October 2026)

The first versioned release: the contract the built-in plugins have used since Phase 1, plus what catalog plugins need.

- **Host contract:** `PLUGIN_API_VERSION`, `PluginHost` and `PluginFactory` (in `./author`, as they name the design system's types) (React, the JSX runtime, React Intl, `@yggdrasil/ui`, this package's runtime), `PluginFactory`, `PluginContribution`, `apiCompatible`, `contributionProblems`, `schemaCheck` (a `SchemaCheck` from a function, as no schema compiles at runtime).
- **Authoring kit:** `@yggdrasil/plugin-api/author` (`definePlugin`, `host`) and `@yggdrasil/plugin-api/jsx-runtime`; `@yggdrasil/plugin-api/ingest` for ingest workers.
- **`AnnotationTypePlugin`** gains `modalities` (the built-in modality plugins a third-party type fits at series, asset and region level) and `defaultConfig` (what a new task of the type starts from).
