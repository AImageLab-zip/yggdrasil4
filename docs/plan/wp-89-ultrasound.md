# WP-89 · Ultrasound stills and cine loops

- **Status:** todo
- **Phase:** 2 (item 9, [later-phases.md](later-phases.md))
- **Depends on:** WP-87
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 9 and the owner's decisions there first)

## Goal

Ultrasound images and cine loops are uploaded and annotated.

## Scope

- DICOM US (single and multi-frame) and MP4 cine; de-identification including burned-in region handling hints; calibration from DICOM regions.
- Cine player reusing WP-87; annotation on frames.

## Out of scope

Doppler analysis.

## Acceptance

- E2E: a synthetic US DICOM and a cine loop are uploaded, viewed and annotated.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
