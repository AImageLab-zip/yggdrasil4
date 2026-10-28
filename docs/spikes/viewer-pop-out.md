# Spike: the viewer in a Picture-in-Picture window

Cornerstone3D 5.11.4, React 19, Chromium 1243 (Playwright 1.63, headless shell). Test: `apps/web/e2e/viewer-pop-out.spec.ts` (runs in `make e2e`).

**Question.** The pop-out window (`packages/viewer-shell/src/popout.tsx`, `docs/architecture.md` §12) moves the task panel and the tool palette to a Document Picture-in-Picture window. Can the viewer go there too? Cornerstone renders every viewport of the page through one rendering engine and one offscreen WebGL context, then copies each frame into the viewport's own 2D canvas. Would a second document need its own engine, or a copy of each frame into a canvas of the window?

**Verdict.** Neither. Moving the viewer's DOM node into the window is enough: the page's one engine keeps drawing into the viewport's 2D canvas, which is now in the window's document. The viewer can pop out with the mechanism the task panel uses, after the three changes listed under "Before offering it".

**Outcome.** The owner chose to offer it (28 October 2026), and the app now does: Pop out the viewer, with the three changes below (`docs/architecture.md` §12). The spike's test became the feature's (`apps/web/e2e/viewer-pop-out.spec.ts`), which also covers the slide, mesh, signal and video viewers. The open points below were settled as noted.

## What the test proves

The app has no viewer pop-out button. The test adds one to the page (the API needs a user activation), opens a window with it, copies the page's stylesheets, and moves the box the viewers fill (the last child of `[data-guide="workspace-viewer"]`) into it. Closing the window puts the node back where it was.

1. **Rendering.** A 64 × 32 PNG with a red and a blue corner marker shows in the window with the same colours, at the same picture pixels, as on the page (`sampleImage` reads the canvas the window shows). The page keeps no Cornerstone canvas while the node is away.
2. **Size.** The page's `ResizeObserver` (`followSize` in `packages/cornerstone/src/engine.ts`) sees the node in the window's document. The engine resizes the viewport to the window, so the canvas's drawn size matches its displayed size: the image is not stretched. When the node comes back, the canvas follows the page's box again.
3. **Wheel.** In an MPR view of a NIfTI volume, the wheel in the window moves through slices. Cornerstone listens for the wheel on the viewport's element, and the element travels with the node.
4. **Drags stop.** A left drag with the window/level tool, done in the window, changes nothing. Cornerstone's `mouseDownListener` follows a drag with `mousemove` and `mouseup` listeners on the page's `document`. The touch listener, the keyboard listener (`keyup`) and several tools do the same. Events in the window never reach that document.
5. **Forwarding fixes drags.** The window's `mousemove` and `mouseup` events, dispatched again as `MouseEvent`s on the page's `document`, are enough: the same drag then changes the window. Coordinates stay right because Cornerstone measures them against the element, which is in the window.

## Before offering it

- **Forward the document-level events.** While the viewer is in the window, forward `mousemove`, `mouseup`, `touchmove`, `touchend` and `keyup` from the window's document to the page's (point 5). The alternative, patching `@cornerstonejs/tools` to listen on `element.ownerDocument`, is a better fix upstream, but it is a patch on every upgrade.
- **Make the viewer a portal zone.** The spike moved a node that React rendered in place. React delegates events to its root container and to portal containers, so a moved node that is neither would lose the React handlers inside it: the shape, mask and calibration overlays' pointer handlers. Render the viewer through the shell's `Zone`/`ZoneSlot` (the task panel's pattern), as the third zone. The overlays' pointer capture (`setPointerCapture`) works on an element in any document.
- **Use the window's device pixel ratio.** `engine.ts`, `LabelmapOverlay.tsx` and the slide, mesh and signal viewers read the page's `devicePixelRatio`. On a second screen with another ratio the canvases would be blurred or oversized. Read `element.ownerDocument.defaultView.devicePixelRatio` instead.

## Not covered

- **Rendering while the page is hidden.** Cornerstone schedules its renders on the page's `requestAnimationFrame`. The headless browser always reports the page as visible, so the test cannot show what happens when the user switches the page's tab or minimizes its window and keeps working in the Picture-in-Picture window. If Chromium throttles the opener's animation frames there, the viewer freezes. Check this by hand in a desktop Chromium before offering the pop-out. *Settled:* in headed Chromium 1243 (under Xvfb, driven over the DevTools protocol without Playwright's anti-throttling flags), a page whose tab went to the background kept 60 animation frames a second while it had a Document Picture-in-Picture window open, and dropped to none without one.
- **Window size.** Chromium limits how large a Picture-in-Picture window can be, and the headless shell ignored the size the test asked for (the window took the page's viewport size). A small always-on-top viewer suits a second screen less than the task panel does. Whether a viewer pop-out is worth offering is a product choice. *Settled:* the owner chose to offer it, like a video's picture-in-picture; the window opens 640 pixels wide with the viewer's proportions.
- **The other viewers.** Only the stack viewer (a PNG) and the MPR volume viewer were tried. The slide viewer (OpenLayers), the mesh viewer (its own WebGL context), the signal viewer and video playback were not. *Settled:* all four work in the window (the slide viewer is the app's own canvas, not OpenLayers): a slide pans, a mesh zooms and turns, a signal takes its keys and pans, and a video plays.
