# Yggdrasil Native Export v1

Status: v1, added in the minor release after `specs-v1.1.0` (WP-54d). Schemas: [`manifest-v1`](manifest-v1.schema.json) (`urn:ygg:schema:export:manifest:1`), [`dataset-card-v1`](dataset-card-v1.schema.json) (`urn:ygg:schema:export:dataset-card:1`) and the export's parameters, [`parameters-v1`](parameters-v1.schema.json) (`urn:ygg:schema:export:parameters:1`). The reference writer is the SDK's export worker (`ygg-export-worker`, `sdk/python-processor`).

The Yggdrasil Native Export is what an export worker (`specs/export/api-v1.md`) writes for the format `ygg-native`: the de-identified originals an admin selected, their decrypted metadata, the selected annotations as W3C Web Annotation-shaped JSON with the files they reference, the project manifests they were made under, and a dataset card (spec §14, §17). It is a **plain zip** (architecture §18): nothing in it is encrypted. The key words MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Parameters

An export's parameters are the plaintext of its `export-parameters` small object (`specs/export/api-v1.md` §2.5), a `parameters-v1` document:

| Member | Meaning |
| --- | --- |
| `formats` | What to write; `ygg-native` here. A worker MUST fail an export that asks for a format its descriptor does not list. |
| `names` | `ids` (default) or `pseudonyms`: how folders under `data/` are named (§3). |
| `tasks` | The tasks the admin selected, each with the labels selected (all when absent). |
| `statuses` | The annotation statuses selected (all when empty). |
| `licence` | `name`, optionally `spdx` and `url`: the licence the dataset card states. |
| `card` | Optional texts for the dataset card: `title`, `summary`, `protocol` (the annotation protocol, when the admin includes it), `notes`. |

The **inputs** are what the admin's client selected and granted: patients, studies, series and assets, and annotations by task, label and status with the derived assets they reference (labels live inside encrypted bodies, so the client filters them). The worker exports exactly the inputs; `tasks` and `statuses` describe the selection in the manifest and the card.

## 2. Archive parts

An export is one or more **archive parts** `part-0001.zip` … `part-NNNN.zip`, each a complete zip. Entries use ZIP64 fields and data descriptors and UTF-8 names; originals are stored, generated JSON and Markdown deflated. Every entry carries the same modification time, the export's creation time (the time its UUIDv7 ID carries), so the same inputs give the same bytes.

Objects are assigned to parts by a pure function of the ordered inputs and the lease's limits (`partMaxBytes` of asset ciphertext, `partMaxEntries` zip entries): the inputs are taken by kind (patients, studies, series, annotations, assets), each kind in object ID order, and a part ends before the object that would take it past either limit. A patient, study, series or annotation is one entry; an asset is one, plus one for its metadata. **Part 1** also holds `project/`, the dataset card and `manifest.json`, which lists every file of every part: a worker writes parts 2 to n first and part 1 last. A worker that resumes an export under a new lease keeps the parts the lease lists, writes each of them again without uploading it to recover its files' digests for the manifest, and MUST fail the export if one does not come out byte for byte the same.

## 3. Layout

```
manifest.json                                  export manifest (§4), part 1
dataset-card.md, dataset-card.json             dataset card (§6), part 1
project/manifest-v{n}.json                     the project manifest versions used, part 1
data/{patient}/patient.json                    a patient's metadata
data/{patient}/{study}/study.json
data/{patient}/{study}/{series}/series.json    with the series' modality plugin and de-identification receipt
data/{patient}/{study}/{series}/{asset id}{suffix}    a de-identified original
data/{patient}/{study}/{series}/{asset id}.json       its metadata
annotations/{task id}/{annotation id}.json     an annotation (§5)
annotations/assets/{asset id}{suffix}          a file annotations reference (a mask), and its .json metadata when it has some
```

- **Folders.** With `names: "ids"` every folder under `data/` is the entity's ID. With `pseudonyms`, a patient's folder is its pseudonym code, a study's its label, timepoint or date, a series' its sequence or description, each the ID when the metadata has none. Names keep letters, digits, `.`, `_`, `-` and spaces (anything else becomes `_`), at most 64 characters, and never end in `.json`; siblings that would share a name all get `_{id}` appended. An entity whose parent is not exported sits under `data/_unlisted/{parent id}/`.
- **Files.** An asset's suffix follows its metadata (`.dcm`, `.nii`, `.nii.gz`, `.nrrd`, `.png`, `.jpg`; `.bin` otherwise); an asset an annotation body references with an `encoding` and no metadata of its own (a processor's labelmap) takes it from the encoding (`nifti+gzip` is `.nii.gz`). An asset is a derived file when an exported annotation's body references it (an `asset` member of any object of the body).
- **Metadata documents** are `{ "id", "kind", "parent"?, "modality"?, "deidReceipt"?, "meta" }` for patients, studies and series and `{ "id", "kind": "asset", "series", "meta" }` for assets, `meta` being the decrypted `entity-meta` (`urn:ygg:schema:data:entity-meta:1`).

## 4. The export manifest

`manifest.json` (`manifest-v1`): `format` (`yggdrasil-native-export`), `formatVersion` (1), the export's ID and creation time, the `generator` (the worker descriptor's ID and version, and its registration ID), the `project` (ID, slug, title), the `manifestVersions` in `project/`, the `selection` (`names`, `tasks`, `statuses` as the parameters state them, and `counts` of patients, studies, series, originals, annotations and derived files) and `parts`, the number of parts. `files` lists every other file of every part, part 1's first, each with its `path`, `part`, `size`, `sha256` (of the file, not of its zip entry) and `role` (`original`, `derived`, `metadata`, `annotation`, `project-manifest`, `dataset-card`). The parts' own sizes and SHA-256 values are the host's (the link's index) or the worker's (`complete`).

## 5. Annotations

Each annotation revision the export holds is one JSON document shaped as a W3C Web Annotation (Web Annotation Data Model, with its JSON-LD context), with Yggdrasil's envelope fields beside it:

```json
{
  "@context": "http://www.w3.org/ns/anno.jsonld",
  "id": "urn:uuid:<annotation id>",
  "type": "Annotation",
  "motivation": "tagging",
  "created": "2026-10-08T10:00:00Z",
  "modified": "2026-10-08T10:05:00Z",
  "creator": { "id": "urn:uuid:<user id>", "type": "Person" },
  "body": {
    "type": "Dataset",
    "format": "application/json",
    "conformsTo": "ygg.segmentation.labelmap@1",
    "value": { "mask": { "asset": "<asset id>", "encoding": "nifti+gzip" }, "segments": [{ "value": 1, "label": "tumour" }] }
  },
  "target": {
    "id": "urn:uuid:<target id>",
    "kind": "series",
    "source": "data/<patient>/<study>/<series>",
    "selector": { "space": "voxel", "frameOfReference": "series" }
  },
  "task": "mask@3",
  "status": "accepted",
  "revision": 2,
  "provenance": { "actor": { "kind": "user", "id": "<user id>" }, "method": "manual" },
  "assets": [{ "id": "<asset id>", "path": "annotations/assets/<asset id>.nii.gz" }]
}
```

- `motivation` is `classifying` for `ygg.classification.*`, `describing` for `ygg.value.*` and other types, `tagging` for geometry and segmentation.
- `creator` is a `Person` (`urn:uuid:` and the user ID) or `Software` (`urn:ygg:processor:` and the processor's manifest ID, with `name` and `softwareVersion`), from the envelope's `provenance.actor`.
- `body.value` is the decrypted body, valid against the type's body schema (`conformsTo`); the selector, if any, is the target's `selector`.
- `target.source` is the archive path of the target (an entity's folder, an asset's file, or another exported annotation's document), absent when the target is not in the export.
- `task`, `status`, `revision` and `provenance` are the envelope's; `assets` maps the files the body references to their archive paths.

## 6. The dataset card

`dataset-card.json` (`dataset-card-v1`) and `dataset-card.md`, its text for people, in part 1: the title (the parameters' `card.title`, else the project's title) and summary; the export, its creation time and the project; the `counts`; the `modalities` (series by modality plugin); the `deidentification` profiles, one per distinct receipt of the exported series (profile, options, tool, standard; their risk flags are counted apart in `riskFlags`); the `annotationProtocol` (each exported task with its name, type, manifest versions, labels restricted to those selected and annotation count; the statuses; the protocol text when the parameters include it); the `licence` (or null); `notes`; the attribution **"Yggdrasil by AImageLab"** (spec §17), which every card MUST carry; and the `generator`.
