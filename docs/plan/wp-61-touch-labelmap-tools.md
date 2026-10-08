# WP-61 · Touch, stylus and labelmap tools

- **Status:** done-with-followups
- **Phase:** 1b — pre-G2 hardening and completion (4. Phase 1 follow-ups: annotation)
- **Depends on:** WP-58
- **Spec:** §12 (touch and tablets; precision tools); `docs/architecture.md` §11

## Goal

Drawing and painting work with touch and stylus, and the two optional labelmap tools from WP-28 exist.

## Inputs from earlier WPs

- WP-27, WP-28: Cornerstone's touch listeners still pan or window while drawing or painting; nothing was tested on tablets or phones.
- WP-28: region growing and stylus pressure were optional extras, not done.
- WP-51: `pointercancel` commits a stroke. WP-42 moved mask parsing into a worker (the WP-28 follow-up about main-thread parsing is closed there).

## Scope

- While a drawing or painting tool is armed, touch and pen input go to the tool and not to Cornerstone's pan and window; two-finger gestures keep panning and zooming.
- Stylus pressure scales the brush radius (within the set size), when the device reports pressure.
- Region growing: a seeded flood within an intensity range from the clicked voxel, limited to the current slice or a bounded 3D region, as one undoable stroke.
- Check the workspace on a tablet-sized viewport with touch emulation; fix what breaks.

## Out of scope

Native apps; Phase 2 annotation types.

## Acceptance

- E2E with touch emulation (`hasTouch`, a tablet viewport): drawing a polygon and painting a stroke with touch create a shape and a mask without panning the image; a two-finger pinch still zooms.
- Vitest: pressure maps to radius; region growing on a synthetic volume fills exactly the connected range and is undone in one step.
- `make check` and `make e2e` are green.

## Handoff notes

**What exists**

- **Touch routing** (`packages/cornerstone/src/touch.ts`): `useTouchGuard(element, claims)` stops single-finger `touchstart`/`touchmove` at the viewport (capture phase) while `claims()` holds, so Cornerstone's touch listeners never see them; two-finger touches and every `touchend` go on. `useBrush` (labelmaps, volume and 2D) claims while the brush is armed on that view; `ShapeOverlay` while a drawing tool is armed or a handle is picked.
- **Pinch:** `StackViewer` and both `VolumeViewer` tool groups (2D planes and the 3D view) bind Zoom to `{ numTouchPoints: 2 }` as well as the secondary button (Zoom's default `pinchToZoom` and `pan`): two fingers zoom and pan, tool armed or not.
- **Gestures in the tools:** a second touch pointer (`isPrimary === false`) drops what the first began: the brush puts the stroke's voxels back (`LabelmapEdit.cancel`, new) and records nothing; shapes drop a box drag or a pending tap. Fingers place a polygon vertex or a box's second corner on lift (`tap`), with `TOUCH_CLOSE_PX` 20 and `TOUCH_DRAG_PX` 10; no brush cursor or rubber band for fingers. Drawing also listens to `pointercancel` now (a cancelled press places nothing).
- **Pen pressure:** `StrokePressure` (touch.ts): a pen's discs are `0.2 + 0.8 × pressure` of the set diameter once the stroke has read a pressure other than 0.5; otherwise (mouse, finger, pen without pressure) the set diameter. `Brush.dab(edit, centre, size)` takes the disc size.
- **Region growing:** `regionGrow(edit, seed, value, inside, box)` and `GROW_LIMIT` in `@yggdrasil/viewer-shell` (pure, 6-connected BFS in an index box; 4-connected when the box is one voxel thick). Brush mode `grow` (`BrushMode`), `SegmentationTool.grow3d`; `volumeGrow` and `imageGrow` in `LabelmapOverlay.tsx` (slice of the index axis along the view's normal, or a cube of the brush diameter in 3D; the whole image on 2D masks), one stroke on press. Web: mode button "Grow" (key L, `MODE_KEYS.grow`, shortcut `tasks.brush-grow`), the range fields shown for it with their own help, "Grow in 3D, within the brush diameter" (`labelmap-grow3d`, volume tasks only), `BrushSettings.grow3d` stored in `ygg-brush`, undo label "Grow {label}". The guide's brush-modes step names L.
- **Tablet layout:** `NARROW_QUERY` / `matchesNow` in `@yggdrasil/viewer-shell` `media.ts`; `WorkspaceShell` starts with the worklist hidden below 64 rem.
- **Test hook:** the stack `ViewerHook.view()` (focal point, parallel scale, VOI).
- `docs/architecture.md` §11: "Region growing", "Touch and pen", "Tablet layout".

**Verification** (this session)

- Vitest: `packages/viewer-shell/tests/labelmaps.test.ts` region growing on a synthetic 20 × 20 × 10 volume (two balls of the range apart, a rim out of range): fills exactly the connected ball, overwrites another label inside it, one diff undone and redone by `applyDiff`; slice and bounded box; seed out of range or box; `GROW_LIMIT`; `cancel`. `packages/cornerstone/tests/labelmapOverlay.test.tsx`: single-finger touch events stop at the viewport while armed, two-finger ones reach it; a finger paints and a second finger drops the stroke (nothing recorded), then painting works again; pen pressure shrinks the disc, 0.5 throughout paints the full size; grow on a volume view and on a 2D mask is one stroke; `StrokePressure` maps pressure to the radius share.
- E2E `e2e/touch.spec.ts` (820 × 1180, `hasTouch`, real touches through CDP `Input.dispatchTouchEvent`): with no tool one finger changes the view (control); taps draw a polygon closed by a tap near its first vertex; a finger's stroke paints the mask; camera and window unchanged by both; a two-finger pinch with the brush armed zooms (parallel scale < 0.9×) and paints nothing; a tap in grow mode (120–140) fills exactly the grey background (server mask: every pixel but the two 12 × 8 markers); "Mask saved.", "All changes saved.", the shape on the server; axe clean; no console error. With the guard disabled the paint step fails (the window moves), so the test checks the routing.
- `make check`: green (pytest 1259 passed, 7 skipped; web 409; cornerstone 92; viewer-shell 37).
- `make e2e` (`CI=1`, fresh servers): 129 passed, 2 skipped (opt-in perf and landing screenshot), no flaky test.

**Deviations and decisions**

- "Two-finger gestures keep panning and zooming": no touch binding existed before (two fingers did nothing), so the viewers now bind Zoom to two touch points (it pans as well). One finger without a tool stays the primary tool (window/level by default).
- Region growing uses the threshold range rather than a tolerance around the seed's value, so the range fields serve both modes; "the current slice" is the whole index slice along the axis closest to the view's normal (on an oblique MPR plane that is not the plane itself); 3D is bounded by the brush diameter. It paints over other labels, as the brush does.
- Fingers place polygon vertices on lift, so a pinch that starts with one finger places nothing; mouse and pen still place them on press.

**Follow-ups**

- Not tried on physical tablets (emulation only); a pen's pressure is unit-tested, not driven in E2E (CDP has no pen pressure for touch emulation).
- The workspace does not switch to the comfortable density (`data-density`, spec §17) on touch devices; its controls stay compact on tablets.
- A shape in progress cannot be panned under with one finger; two fingers do it.

**Gotchas**

- jsdom's synthetic pointer events have no `isPrimary`: the overlays test `isPrimary === false`, not `!isPrimary`.
- After a pinch zoom, image corners leave the view and the labelmap test hook reads 0 there: sample pixels near the centre.
