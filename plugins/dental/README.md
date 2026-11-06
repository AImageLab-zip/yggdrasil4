# Dental plugin: `it.unimore.aimagelab.dental`

A catalog plugin for Yggdrasil 4, and the worked example of every extension point of the browser plugin API (`packages/plugin-api`, version 1.10.0). It is **not** built into the app: a superadmin adds it in the console's **Plugins** section, like any third-party plugin. Start with the template plugin (`examples/plugin-template`) and the guides on the landing site ("Plugins and the plugin catalog", "Writing a task plugin", "Writing a modality plugin"); come here to see each member of the contract used for real.

| Provides | What it is |
| --- | --- |
| `it.unimore.aimagelab.dental.odontogram@1` | An FDI tooth chart: one status per charted tooth, at patient or study level, with any modality. |
| `it.unimore.aimagelab.dental.tooth-marker@1` | A point on a 2D image or a volume slice, labelled with an FDI tooth number. |
| `it.unimore.aimagelab.dental.photo-set@1` | Orthodontic intraoral photos in five views: frontal, left and right buccal, upper and lower occlusal. |

```bash
pnpm --filter @yggdrasil/plugin-dental test    # contract, components, rules, ingest, stripping, catalogs
pnpm --filter @yggdrasil/plugin-dental build   # the package in dist/
```

`dist/` holds the package: `plugin.js`, the catalogs `messages.en.json` and `messages.it.json`, the guide figure `fdi-chart.svg` (from `files/`) and `yggdrasil-plugin.json`, which pins each by its integrity. Pick **all five files** together in the console, check the details, enable it and reload. The E2E test `apps/web/e2e/dental-plugin.spec.ts` does exactly that, then charts teeth in a project (in Italian too) and uploads photos.

## Extension points, and where they are

| Feature | Extension point | Where |
| --- | --- | --- |
| One ES module, no runtime imports; React, React Intl and the design system from the host | `definePlugin`, `host()`, `jsxImportSource` | `src/index.tsx`, the pragma of each `.tsx` |
| Package manifest with the integrity of the module and of each file | `plugin/package-v1` (`files`, `messages`) | `src/manifest.json`, `scripts/package.ts` |
| English and Italian catalogs in the package, merged by the app; components format with the app's React Intl | `messages`, `host().intl.useIntl()` | `src/messages.ts`, `src/i18n.ts`, `tests/i18n.test.ts` |
| What the app shows for the plugin, translated: type names, descriptions and examples, the photo set's name and description, its de-identification choices | `nameId`, `typeHelp` (`helpIds`), `messageIds`, `DeidChoice.nameId`/`descriptionId` | `odontogram/type.ts`, `marker/type.tsx`, `photo/modality.ts` |
| Body and config checked without compiling schemas (the CSP forbids `eval`) | `body`, `config`: `schemaCheck` | `src/odontogram/model.ts` (`bodyProblems`, `configProblems`), `src/marker/type.tsx` |
| A new task's starting config | `defaultConfig` | `DEFAULT_CONFIG` in `model.ts` |
| Task levels; built-in modalities a third-party type joins | `levels`, `modalities` | `odontogram/type.ts` (patient, study), `marker/type.tsx` (series, asset on `ygg.image2d@1`, `ygg.volume@1`) |
| Selectors | `selector` | odontogram: none; marker: a required `Point` |
| Checks that need the config: tooth outside the dentition, status not allowed, implant on a deciduous number, retained deciduous on a permanent number | `validate` | `validate` in `model.ts` |
| Show-if ("if any implant") | `conditionValue` | `conditionValue` in `model.ts`: the statuses a chart holds |
| Config IDs answers use (manifest rule 6) | `references` | `references` in `model.ts` (statuses and the dentition's teeth), `marker/type.tsx` (teeth) |
| Digit keys | `numberKeys`, `InputProps.onItemFocus` | in the control: digits on a focused tooth (`components.tsx`); on the task panel: the tooth chosen in the chart (the control reports it), else every uncharted tooth (`numberKeys` in `model.ts`) |
| Consensus | `aggregation`, `consensus` | `consensus` in `model.ts`: majority vote tooth by tooth |
| Inter-reader agreement | `agreement` (`set` scale) | `agreement` in `model.ts`: "tooth:status" pairs |
| Pairwise comparison | `compare` | odontogram: overlap per status (`overlaps`; `differingTeeth` lists the teeth); marker: distance, measured by the host |
| Statistics | `extent` (`count`) | odontogram: teeth per status (missing, implant…); marker: one per marked tooth |
| The reader's control: keyboard-operable, React Aria | `input` | `OdontogramInput` in `components.tsx`; `MarkerInput` in `marker/type.tsx` |
| The answer, read only | `display` | `OdontogramDisplay`, `MarkerDisplay` |
| The wizard's editor | `configEditor` | `OdontogramEditor`, `DentitionPicker`, `MarkerEditor` |
| Guideline cards per status, with example images | `guidelines`: `itemGuidelines("statuses")` | `odontogram/type.ts` |
| A bundled image: how FDI numbers the teeth | the package's `files`, `fileUrl` | `files/fdi-chart.svg`, `ChartGuide` in `components.tsx` (inline SVG on a host without files) |
| A shape drawn by the host's viewers | `shape` (`ShapeTool`: `Point`, labels per tooth) | `marker/type.tsx` |
| Modality descriptor: formats, layouts, hanging protocols, sequences, annotation types | `descriptor` | `src/photo/modality.ts` |
| De-identification profile and option | `deid` (`DeidCatalog`) | `modality.ts`; applied in `src/photo/strip.ts` |
| Routing files by their first bytes | `accept` | `modality.ts` |
| Ingest worker: scan, review, describe, prepare, identify, preview | `ingest`, `serveIngest` | `src/photo/pipeline.ts`, started from `src/index.tsx` |
| Why a photo is left out, in the uploader's language | `ScanResult.rejected[].reason` | `scan` in `pipeline.ts` (code `view`) |
| Thumbnails, drawn upright | `ScannedSeries.thumbnail`, `IngestPipeline.thumbnail` | `thumbnail` in `pipeline.ts`, `photo/orientation.ts` |
| Viewer per layout | `viewers`, `layoutsFor` | `src/photo/Viewer.tsx` (`single`) |
| Hanging protocol: the five views on a 2 × 3 grid | `hangingProtocols` | `fiveViews` in `modality.ts` |
| The wizard's preview on synthetic photos | `previewSamples` | `src/photo/samples.ts` |

## The odontogram

- **Teeth** (`src/teeth.ts`): permanent 11–18, 21–28, 31–38, 41–48; deciduous 51–55, 61–65, 71–75, 81–85. The config's `dentition` (`permanent`, `deciduous`, `mixed`) says which the chart shows. Rows read as a dentist faces the patient: the patient's right on the reader's left, in every language.
- **Statuses**: present, missing, implant, crown, root remnant, impacted, retained deciduous. The config lists those readers may record (all by default), each with an optional guideline and example images.
- **Body**: `{"teeth": {"11": "present", "36": "implant"}}`, the **charted teeth only**. A tooth left out was not assessed, which is not the same as present; "Mark the uncharted teeth: Present" (or the digit of "present" on the task panel) fills the rest. An empty chart is no answer.

A follow-up task that shows only when the chart holds an implant, in a manifest:

```json
{ "id": "chart", "name": "Dental chart", "type": "it.unimore.aimagelab.dental.odontogram@1", "level": "patient",
  "config": { "dentition": "permanent", "statuses": [{ "id": "present", "name": "Present" }, { "id": "implant", "name": "Implant" }] } },
{ "id": "implants", "name": "Implants on the radiograph", "type": "it.unimore.aimagelab.dental.tooth-marker@1", "level": "series",
  "modality": "opg", "config": { "dentition": "permanent" },
  "showIf": { "op": "in", "ref": "chart", "values": ["implant"] } }
```

## The photo set

**Views from file names** (`src/photo/views.ts`). The file name is split into words (at punctuation, spaces, digits and camelCase); exactly one view's words must appear:

| View | Words |
| --- | --- |
| `frontal` | frontal, front, frontale, anterior, ant |
| `left-buccal` | left, sx, sin, sinistra, sinistro |
| `right-buccal` | right, dx, des, destra, destro |
| `upper-occlusal` | upper, max, maxilla, maxillary, sup, superior, superiore |
| `lower-occlusal` | lower, mand, mandible, mandibular, inf, inferior, inferiore |

"buccal", "lateral", "occlusal" and the like decide nothing. A name with the words of no view, or of two (`upper_left.jpg`), is refused with the code `view`, and the upload page says why in the uploader's language. Photos of one folder and view form a series, matched to the entry's sequence for that view (by ID, name or keyword: `left-buccal`, "Left buccal", `front`). Declare the five sequences in the manifest entry so the hanging protocol finds them:

```json
{ "id": "photos", "plugin": "it.unimore.aimagelab.dental.photo-set@1", "name": "Intraoral photos",
  "sequences": [{ "id": "frontal", "name": "Frontal" }, { "id": "left-buccal", "name": "Left buccal" },
    { "id": "right-buccal", "name": "Right buccal" }, { "id": "upper-occlusal", "name": "Upper occlusal" },
    { "id": "lower-occlusal", "name": "Lower occlusal" }],
  "hangingProtocol": "five-views" }
```

**De-identification** (`src/photo/strip.ts`): the profile `strip-metadata` always removes EXIF (camera, serial number, dates, GPS), XMP, IPTC, comments, thumbnails and PNG text chunks, by an allowlist of what decoders need, without encoding the pixels again. The option `keep-icc-profile` (on by default) keeps the colour profile. Stripping is not optional: the worker never hands the host unstripped bytes. The EXIF orientation is kept as asset metadata, and the viewer turns the photo upright.

## What the plugin API could not do, and what this plugin does instead

Plugin API 1.10.0 added what this list asked for that every plugin can use: translations of what the host shows (type names, descriptions, examples, the descriptor, the de-identification catalog), refusal reasons on the upload page, images in the package (the guide figure), thumbnails a modality plugin draws, and digit keys on the item a control is on. What is left:

- **Links between annotations.** `references` names a config's IDs (manifest rule 6), and relations were withdrawn, so a tooth marker cannot point at the odontogram's answer. Both key teeth by the same FDI number, and a marker task can show only when the chart holds a status (show-if, above).
- **Guideline examples from the package.** A guideline's example images are project assets an admin uploads; the package's images serve the plugin's own components (the guide figure), not a task's guideline cards.
- **The built-in 2D viewer.** The host gives catalog plugins neither `@yggdrasil/cornerstone` nor the viewer shell's slots and tools, so the photo set has its own viewer (WebCodecs' `ImageDecoder`, which needs no Blob or URL). It draws no shapes, and its descriptor offers no shape types; a browser without `ImageDecoder` says so instead of showing the photo, and its photos get no thumbnail.
- **Pixel masks.** Masking would mean encoding a photo again: `prepare` refuses masks (code `mask`) and `preview` reports `maskProblem: "compressed"`.
- **Agreement per tooth.** An agreement scale takes one value per answer, so a chart is compared as a set of "tooth:status" pairs, each pair a yes or no.
- **Server-side checks** cover built-in modalities only: the server does not check the photo set's formats, profile or layout.
