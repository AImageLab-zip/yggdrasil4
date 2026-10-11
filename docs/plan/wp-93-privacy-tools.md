# WP-93 · Pixel privacy tools

- **Status:** todo
- **Phase:** 2 (item 12, [later-phases.md](later-phases.md))
- **Depends on:** WP-79
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 12 and the owner's decisions there first)

## Goal

Uploads can find and hide identifying pixels.

## Scope

- OCR (tesseract.js) highlighting of burned-in text before upload; a rectangle mask tool applied across a series before encryption.
- A head CT/MRI defacing processor example.
- HEIC photos at ingest.

## Out of scope

Automatic face detection in photos.

## Acceptance

- E2E: a synthetic image with burned-in text is highlighted and masked before upload; the uploaded pixels are masked.
- Guides for new or changed pages; FormatJS messages (en and it); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

(to fill in)
