# WP-90 · Surface meshes

- **Status:** done-with-followups
- **Phase:** 2 (item 10, [later-phases.md](later-phases.md))
- **Depends on:** WP-83
- **Spec:** the sections this topic touches (read [later-phases.md](later-phases.md) item 10 and the owner's decisions there first)

## Goal

STL, PLY and OBJ meshes are uploaded, viewed in 3D and annotated.

## Scope

- Ingest and encrypt meshes; VTK.js viewer; `mesh` selectors; landmarks and regions on meshes; export.

## Out of scope

Mesh editing.

## Acceptance

- E2E: upload an STL, place landmarks, reload, export.
- Guides for new or changed pages; FormatJS messages (en; Italian is WP-80, last); axe on new routes; authz sweep gates for new API operations.
- `make check` and `make e2e` are green.

## Handoff notes

**Status: done-with-followups** (13 October 2026, one session). STL, PLY and OBJ meshes are uploaded (de-identified, nothing converted), viewed in 3D with VTK.js, annotated with landmarks and painted regions, and exported. `docs/architecture.md` §27 is the design record; contracts **1.16.0**.

### What exists now

- **Contracts 1.16.0** (additive; changelog in `specs/README.md`): `annotation/selectors-v1` `mesh` space (`MeshSelector`: a 3D `Point` or a `VertexSet`) and the `VertexSet` geometry (`indices`, ascending without repeats); `data/entity-meta-v1` asset `mesh` (`MeshAssetStructure`: `vertices`, `faces`, `min`, `max`, `colors`, `encoding`; it defines the vertex numbering); new type `ygg.geometry.mesh-region@1` (`specs/types/`); `native-v1.md` (suffixes `.stl`, `.ply`, `.obj`; mesh shapes in tables). Fixtures under `selectors-v1`, `payload-v1`, `entity-meta-v1`, `types/ygg.geometry.mesh-region`.
- **`@yggdrasil/deid/mesh`** (`packages/deid/src/mesh/`): `read.ts` (`readMesh`, `meshStructure`, `meshFormat`, STL welding, PLY header and data in three encodings, OBJ statements with continuations and negative indices) and `deid.ts` (`deidentifyMesh`, risk flag `surface`). Tests `packages/deid/tests/mesh.test.ts`.
- **Ingest** (`packages/ingest`): formats `stl` (by name), `ply` (magic), `obj` (by name); the scan reads each mesh whole and refuses unreadable ones with `mesh-format`; `prepare` writes `mesh` metadata; media types `model/stl`, `application/octet-stream`, `model/obj`. Test: `pipeline.test.ts` "surface meshes (WP-90)".
- **Plugin `plugins/modality-mesh`** (`ygg.mesh@1`, `MESH_INGEST`, layout `mesh` = `MeshViewer`), registered in `apps/web/src/plugins.ts`, the E2E stub ingest worker, `deploy/docker/api.Dockerfile`, `test_manifests.py`.
- **Annotation type** `meshRegion` in `plugins/annotation-geometry` (selector `VertexSet`, spaces `mesh`, kind `mesh-region`); `@yggdrasil/plugin-api`: `GeometryType` `VertexSet`, `ShapeKind` `mesh-region`, payload rule `indices-unordered`.
- **Viewer** (`packages/cornerstone`): `mesh.ts` (orthographic camera, orbit, pan, zoom about the pointer, rays, Möller–Trumbore picking, brush vertices, normals, sorted set operations, colour blending; tests `tests/mesh.test.ts`) and `MeshViewer.tsx` (VTK.js rendering, pointer and touch gestures, landmarks, region brush with erase, keyboard shortcuts `mesh.*`, Place/Enter at the view centre via `Drafts` and `ShapePlacers`, an `sr-only` list of the shapes, test hooks). `@kitware/vtk.js` 36.4.1 is now a direct dependency (pnpm catalog), the same copy Cornerstone uses. Anchors: `mesh-viewer`, `mesh-canvas` (`data-vertices`, `data-faces`, `data-shapes`, `data-scale`), `mesh-tools`, `mesh-zoom-in`, `mesh-zoom-out`, `mesh-fit`, `mesh-brush`, `mesh-brush-smaller`, `mesh-brush-size`, `mesh-brush-larger`, `mesh-erase`, `mesh-size`, `mesh-shapes`, `mesh-shape`.
- **Web:** tool key **M** (`TOOL_KEYS["mesh-region"]`), reject reason `mesh` (`upload.rejectedMesh`), review flag `surface` (`upload.review.flag.surface`), the region field's hints (`shapes.regionHint`, `shapes.regionEditHint`), guide steps `mesh-canvas` (`guide.workspace.mesh`) and mesh task texts (`guide.task.meshPoint`, `guide.task.meshRegion`, `guide.task.meshShapeEdit`); statistics compare regions by vertex sets (`stats/shapes.ts`).
- **SDK export:** `.stl`, `.ply`, `.obj` suffixes (`job.py`), `VertexSet` indices in task tables (`export/tables.py`); test `test_mesh_shapes_in_tables`.
- **Synthetic data:** `scripts/seed/synthetic.ts` `SPHERE`, `sphereMesh`, `sphereStl`, `spherePly`, `sphereObj`.
- **E2E** `apps/web/e2e/mesh.spec.ts` (the acceptance, 2 tests).
- **Docs:** architecture §27 and deviation 13; later-phases item 10; landing `annotate.md`, `export.mdx`, `privacy-security.md`.

### Verification

- `make check`: green (lint, typecheck, every Vitest suite: web 576 passed, 1 skipped; deid 228; cornerstone 206; ingest 42; annotation-geometry 14; modality-mesh 4; pytest 1761 passed, 8 skipped).
- `e2e/mesh.spec.ts` alone: 2 passed (with the seed project). Upload through the real ingest: a point cloud refused with its message, the review's `surface` flag and the header change, axe; the stored STL keeps its 528 triangles byte for byte with the header zeroed and no planted name; the viewer draws with WebGL (lit surface at the front, background at the corner, read from the canvas); two landmarks placed with **P** and clicks land within 0.05 mm of the clicked vertices; a region painted with **M**, extended by a second stroke, erased with Shift at one vertex (indices checked, red where it stays and plain where erased); after a reload all three shapes are back and a click selects a landmark (panel row selected); no plaintext Blob or URL, no page errors, production CSP; the export holds the STL as stored and `tables/tasks/landmarks.csv` (2 rows, `space` `mesh`, 3D coordinates) and `regions.csv` (`VertexSet` with the vertex indices).
- `CI=1 make e2e`: 178 passed, 3 skipped (opt-in).

### Decisions (taken without the owner, as the session's standing guidance asks)

- **Nothing converted at ingest:** meshes stay STL, PLY or OBJ; de-identification removes text (STL headers and names, PLY comments and `obj_info`, OBJ comments, names, materials and non-geometry statements) and trailing bytes, never touching vertices or faces; `prepare` stays deterministic. Point clouds are refused rather than meshed.
- **Vertex numbering as a contract**, with STL welded by exact float32 position (−0 as 0) in order of first appearance, so selectors are stable across viewers, processors and exports.
- **Regions are vertex sets** (`VertexSet`), not face sets (deviation 13); landmarks are 3D points in the mesh's coordinates (not vertex indices), so they sit where clicked.
- **Regions are shapes** (`ygg.geometry.mesh-region@1` with a `VertexSet` geometry), so autosave, undo, review, region-level tasks and exports reuse the shape path.
- **VTK.js for drawing only**: the camera and picking are our own (`mesh.ts`), orthographic, so clicks and stored points agree exactly and are unit-tested; no VTK interactor.
- **Brush semantics:** adds to the selected region of the same task and label, else starts one; Ctrl starts a new one; Shift or Erase removes from the selected region, else from every region of the reader's task.
- **Risk flag `surface`** on every mesh (3D face scans are recognizable).

### Follow-ups

- Face sets in the contract; geodesic brushes; surface measurements (distances, region areas); textured OBJ/PLY display.
- A picking acceleration structure (BVH) for meshes of millions of triangles (picking tries every triangle now); parsing in a worker for very large meshes.
- A mesh in the seed demo and a wizard preview sample for meshes.
- Processors writing mesh shapes need nothing new (selectors are JSON), but no reference processor exercises it.
- Italian texts of the new messages (WP-80).

### Gotchas

- Points on a mesh use the generic point task text in the panel ("draw on the image"); the guide says "click the mesh" (`guide.task.meshPoint`).
- The landmark sphere is drawn over the surface colour: pixel checks of region colours must avoid landmarks.
- `readPixels` on the VTK canvas works only right after a render (`preserveDrawingBuffer` is off): the `sample` hook renders first.
