# WP-59 · Shape editing and accessibility: relabel, holes, single-pointer edits

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-52; after WP-54g (the last export WP)
- **Spec:** §6 (geometry), §12 (WCAG 2.2 AA; precision tools); `docs/architecture.md` §11

## Goal

Shapes can be relabelled, polygons can get holes, and every edit has a single-pointer and keyboard path, so drawing meets WCAG 2.5.7 for editing as it already does for creation.

## Inputs from earlier WPs

- WP-27: a shape cannot be relabelled from the panel, although `LabelInput` exists; polygons with holes display and edit, but drawing makes outer rings only.
- WP-37: moving or reshaping a shape needs a drag (`packages/cornerstone/src/ShapeOverlay.tsx`); drawing a box has a two-click alternative. The keyboard-only pass (`apps/web/e2e/a11y-routes.spec.ts`) covers form tasks, not drawing.
- WP-52: in-progress shapes and edits live in device drafts; edits commit on `pointercancel` and page hide.

## Scope

- **Relabel** a selected shape from its row in the panel (the shape's label control), autosaved.
- **Holes:** a "cut hole" mode that draws an inner ring into the selected polygon (same finishing gestures as polygons).
- **Single-pointer edits:** select a shape, then click a handle and click its destination (move a vertex, a box corner, or the whole shape by its centre handle); arrow keys nudge the selected shape or vertex (with a modifier for larger steps), Delete removes a selected vertex where valid.
- **Keyboard pass:** extend the keyboard-only E2E to draw a box and a point with the keyboard alternatives that exist, and to move and relabel a shape.
- The workspace tour and cheat sheet name the new gestures (messages through FormatJS).

## Out of scope

Touch and stylus input (WP-61). Proposals in annotate mode (WP-60).

## Acceptance

- Vitest for the geometry operations (move by click-click, nudge, insert a hole, delete a vertex) including invalid results refused (a polygon below three vertices).
- E2E: relabel a box, cut a hole in a polygon, move a shape by two clicks and by arrow keys; reload: all kept.
- The keyboard-only pass covers drawing and editing; axe finds no violation on the workspace in both themes.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Geometry** (`packages/cornerstone/src/shapes.ts`, pure): `ViewShape` gains `centre` (the centre handle: a box's middle, the mean of a polygon's outer vertices, a point itself), `removeVertex(index)` (polygons only; undefined when the vertex's ring would keep fewer than three) and `withHole(ring)` (undefined unless the ring has three or more vertices, some area, does not cross itself, lies strictly inside the outer ring and apart from the other holes; wound against the outer ring; patient-LPS rings are put on the polygon's own plane). `HandleRef` (`number | "centre"`), `moveTo(shape, handle, world)` (a click), `nudge(shape, handle, offset)` (a key), `holeFits(rings, hole)` (2D). Tests in `tests/shapes.test.ts` (7 new).
- **Shape layer** (`packages/viewer-shell/src/shapes.ts`): `DrawingTool.hole` and `ShapeSketch.hole` (the polygon's shape key), `ShapeLayer.cut(key, selector)`, optional `ShapeLayer.placers` (`ShapePlacers`: views join, the panel's button asks them in turn).
- **Overlay** (`packages/cornerstone/src/ShapeOverlay.tsx`): a selected, editable box or polygon draws a centre handle (`data-guide="shape-centre"`); a click on a handle (or on a selected point) picks it (`data-picked` on the shape and the handle: an index or `centre`), the next press on the image or on any shape puts it there, a click on the picked handle drops it, a drag still works as before. The hole tool draws where its polygon shows (other views keep their tools) with the polygon gestures; a refused hole says so (`data-guide="shape-hole-refused"`) and stays in progress. `place()` draws the armed shape at the view's centre (point; box and polygon a square of a fifth of the view's smaller side; a hole a square around the polygon's centre, halved until it fits) and puts the tool down. Polygons render as one even-odd `<path>` (holes show and take no presses); shapes carry `data-rings` and `data-centre`. `Drafts` is now a small store: each view reports whether it shows the selected shape, editable, with no tool and nothing in progress; `useShapeEditing(drafts)` tells the viewers, whose ArrowUp/ArrowDown (slices) are unregistered meanwhile. `ShapeKeys` adds the arrows and Shift+arrows (1 and 10 canvas pixels), `.` and `,` (next and previous handle: vertices, then the centre), Enter also places, Escape also drops the pick, Delete and Backspace also remove the picked vertex. Tests in `tests/shapeOverlay.test.tsx` (7 new).
- **Host** (`apps/web/src/annotate/shapes.ts`): `ArmedTool.hole`; `WorkspaceShapes.relabel(key, labelId)` (body from the type's `body(label)`), `cutHole(key)` (toggle; selects the polygon), `place()`; `layer.cut` (one undo entry "Cut a hole in …", drops the hole's sketch, puts the tool down). Payload edits go through one `edit()` helper on the undo stack ("Relabel as …"). Deleting a polygon drops its hole in progress. Session sketches (`session.ts`) carry an optional `hole` in the device draft (`decodeSketch` refuses a `hole` on a box).
- **Panel** (`ShapeTaskField.tsx`): the selected own, editable shape's row has `shape-edit` with the label `Select` (`shape-relabel`, tasks with two or more labels), "Cut a hole" for polygons (`shape-hole`, toggle) and a one-line hint; an armed tool shows "Place in the view" (`shape-place`); the hole tool shows `shape-hole-hint`. `TaskPanel.tsx`: Shift+G (`HOLE_KEY` in `keys.ts`, `tasks.tool-hole`) arms the hole tool on the selected polygon. Test: `ShapeTaskField.test.tsx` "relabelling".
- **Tour** (`guides/generate.ts`): after a geometry task's label steps, a `shape-labels` step (`guide.task.shapeEdit`, plus `guide.task.hole` with the key for polygons). The cheat sheet lists the new shortcuts from the registry.
- **E2E** `e2e/shape-editing.spec.ts` (fresh project, the orientation phantom): (1) relabel a box from its row, move it by its centre handle with two clicks, grow it by a picked corner, nudge it with ArrowRight and Shift+ArrowDown, draw a polygon and cut a hole with the hole tool, a hole outside refused; axe; reload: the same selectors and labels, and the server holds `cyst` and two rings. (2) Keyboard only: P and "Place in the view" draw a point, arrows move it, O and Enter place a box, `.` picks a corner and Shift+ArrowLeft moves it alone, Escape drops it, Tab to the label control, Enter, ArrowDown, Enter relabels; saved; axe in both themes.

**Deviations**

- The keyboard drawing pass is in `shape-editing.spec.ts`, not in `a11y-routes.spec.ts` (whose project has no images to draw on); its header points there. The sign-in half stays in `a11y-routes.spec.ts`.
- Keyboard drawing is "place at the centre, then move": there was no keyboard alternative to draw before; a keyboard cursor would have taken the arrow keys from slice stepping while a tool is armed. Placing puts the tool down so the arrows move the new shape at once.
- Arrow keys nudge only while the selected shape is visible, editable and no tool is armed; otherwise they stay the viewer's slice keys (so drawing on many slices still scrolls with the arrows).
- Shift+G for the hole tool (H is pan, K is free but carries no meaning).

**Verification**

- `make check`: green (Vitest: cornerstone 80, web 408, viewer-shell 32, every other suite unchanged; pytest 1259 passed, 7 skipped).
- `make e2e` (`CI=1`, fresh servers): 125 passed, 2 skipped (the opt-in perf and landing-screenshot specs), including both `shape-editing.spec.ts` tests and the axe sweep. After the last host change (a hole in progress dropped with its polygon), `shape-editing.spec.ts` and `autosave-shapes.spec.ts` again: 10 passed.

**Follow-ups**

- A hole in progress whose polygon changed on another device (conflict) stays on the device until its polygon is deleted here or the reader finishes or cancels it with the hole tool.
- Nudging pushes one undo entry per key press (no merging of consecutive nudges).
- Moving a vertex can still make a polygon cross itself; only holes are checked.

**Gotchas**

- `Drafts.report` is called from each overlay's effect; viewers and `ShapeKeys` swap their arrow shortcuts in the same commit (passive cleanups run before mounts), so the registry never sees both.
- With the hole tool armed, the label toggles of the task show none selected (the tool is the hole's), and digits re-arm a normal tool.
