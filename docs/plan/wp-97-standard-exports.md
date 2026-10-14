# WP-97 · Exporter plugin API and standard exports

- **Status:** done-with-followups
- **Phase:** 2 (item 2, item 4, [later-phases.md](later-phases.md))
- **Depends on:** WP-81
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 2, item 4 and the owner's decisions there first)

## Goal

The export worker gains a public exporter plugin API and the standard formats.

## Scope

- Exporter plugin API (Python entry points), the contract the built-in formats use.
- DICOM SEG (including Label Map Segmentation, Sup 243) and DICOM SR (TID 1500); dataset layouts for nnU-Net, BIDS, MONAI, COCO and Hugging Face; exports of the new modalities as they exist.

## Acceptance

- Each format validated (dciodvfy / highdicom for DICOM; each tool's own loader for the layouts) in tests.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Reconciled scope.** WP-81's notes ask nothing of exports beyond `consensus`/`derived_from`, which the native layout already writes. "Exports of the new modalities as they exist" were built by their own WPs (videos and frame masks WP-87, slides and GeoJSON WP-88, ultrasound WP-89, meshes WP-90, signals WP-91, recordings WP-92, snapshots WP-96): this WP adds the plugin API and the standard formats, which take what each modality can hold and report the rest. No API route, page or route of the web app is new, so no authz gate or axe route was added; the Export page names the new formats (FormatJS, `export.format.*`) and its guide text mentions them.

**What exists**
- `sdk/python-processor/src/yggdrasil_processor/export/plugins.py`: the exporter plugin API (`Exporter`, `ExportView`, `Output`, `EntityInfo`/`AnnotationInfo`/`AssetInfo`, `ExporterError`, `discover()` over the entry point group `yggdrasil.exporters`). The worker (`worker.py`: `_View`, `write_exporters`, planning hooks in `survey`) calls the hooks, offers `read`/`head` of requested assets (decrypted again from storage), writes plugin files in part 1 under `{format}/` with role `exporter`.
- `export/standard/`: `dicom.py` (`dicom-seg`, `dicom-seg-labelmap`, `dicom-sr`; highdicom), `layouts.py` (`nnunet`, `monai`, `bids`), `coco.py`, `huggingface.py`, `common.py`; registered in `sdk/python-processor/pyproject.toml` `[project.entry-points."yggdrasil.exporters"]`. New SDK extra `formats` (highdicom, numpy, nibabel, pydicom), installed by the export worker image and the workspace.
- `volumes.py` reads in-memory assets (`Asset.data`, NIfTI inflated no further than its header) and gains `nifti_bytes`.
- Descriptors 0.3.0 list the formats; `BUNDLED_DESCRIPTORS` (web) has the new SHA-256; `ygg-export-worker descriptor --plugins`.
- Contracts 1.23.0: `specs/export/native-v1.md` §11, `manifest-v1` role `exporter` (fixture `valid/exporter.json`).
- Tests: `sdk/python-processor/tests/test_export_standard.py` (each format read back with highdicom, nibabel, pybids and the BIDS validator, pycocotools, Hugging Face `datasets`; nnU-Net's and MONAI's own loaders when installed; a third-party plugin, its folder rule and descriptor rule). CI's SDK job installs the loaders with `YGG_REQUIRE_LOADERS=1`.

**Decisions** (architecture §18 "As built in WP-97"): plugins re-read their assets from storage (no tee, no plaintext on disk); plugin files in part 1, uncounted against part limits; native layout, tables, labelmaps stay in the worker (they decide parts and must be reproducible on resume); one-label formats choose consensus > status > earliest; BIDS for MR only, suffix from the de-identified header; COCO names the originals (no copies); Hugging Face is JSONL configs, no embedded images; private coding scheme `99YGG`; highdicom read-back instead of dciodvfy (not packaged for the runners); pyjpegls dropped from the workspace (`override-dependencies`: no 3.14 wheel), so JPEG-LS series do not convert to NIfTI.

**Verification:** `make check` green (1893 Python tests passed); `make e2e` green (185 passed, 3 skipped); the SDK's export tests also pass on Python 3.10 with the loaders (`uv run --isolated --python 3.10 …`); the export worker image builds with the new extra and discovers the eight formats.

**Follow-ups**
- nnU-Net's and MONAI's own loaders (`verify_dataset_integrity`, `load_decathlon_datalist`) need PyTorch and are not installed in CI; their tests run them only where installed. dciodvfy is not run either.
- DICOM SEG of multi-frame (enhanced) instances, of video frames and of sources without a Frame of Reference UID; DICOM SR of study- and patient-level answers, of text answers, of 3D boxes and three-axis oriented boxes; COCO points (keypoints) and lines; BIDS for CT and PET (no BIDS 1.10 suffix) and for NIfTI series (no header to tell the contrast): all listed in the reports, not written.
- An admin cannot choose a BIDS suffix or an nnU-Net reader policy on the Export page (both fixed rules); a parameter would need a contract change.
- Part 1 may exceed `partMaxBytes` by the volume layouts' images; a per-plugin part would need the plugin contract to be reproducible across leases.
