# WP-88 · Whole-slide images

- **Status:** todo
- **Phase:** 2 (item 7, item 20, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 7, item 20 and the owner's decisions there first)

## Goal

Pathology slides are uploaded, viewed and annotated, including the formats Yggdrasil 3 handled (P5).

## Scope

- Formats: DICOM-WSI, pyramidal TIFF, OME-TIFF, SVS, NDPI, MRXS; flat JPEG/PNG converted to pyramidal TIFF in the browser (wasm-vips); confocal endomicroscopy.
- Encrypted tiles with chunk-range reads; viewer (OpenSeadragon or OpenLayers + geotiff.js) with `slide` selectors.
- Annotation tools on slides (points, polygons, boxes, measurements); GeoJSON export.

## Out of scope

Stain normalisation; slide-level AI.

## Acceptance

- E2E with a small public test slide: upload, pan and zoom, draw a polygon, export GeoJSON.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
