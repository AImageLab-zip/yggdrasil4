# WP-97 · Exporter plugin API and standard exports

- **Status:** todo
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

(to fill in)
