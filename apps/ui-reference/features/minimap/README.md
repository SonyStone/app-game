# Minimap navigator

A minimap keeps the whole document visible while the main viewport shows a small region. Its marker answers where you are and gives you a short route to somewhere else. Photoshop calls this a Navigator panel. Code editors and games commonly call it a minimap.

## Interactions

Drag the dark marker with a mouse, finger or pen to move the camera. The point you grabbed stays under the pointer. Press elsewhere in the overview to center the camera there, then keep dragging if needed. Navigation keeps the existing zoom and rotation. The center stops at document edges, where the visible marker clips to the document.

The demo starts with a 30-degree rotated camera. Use the rotation toggle to compare the quad with an aligned rectangle. The illustrated document moves under the fixed viewport; the overview remains fixed in the corner.

## How to build it

Copy `createMinimap.ts`. Supply accessors for world bounds, ordered viewport corners and overview size, plus an `onCenter` callback that updates your camera. For a rotated camera, inverse-transform all four screen corners in perimeter order. The factory derives its center from their average. `toOverview` and `toWorld` share a letterboxed transform, including optional physical X aspect and inverted world Y. A zero-size overview ignores navigation until layout is ready.

Render `marker()` as an SVG polygon. It clips the quad against all four document edges, so partial coverage may have more than four vertices. Feed local overview coordinates to `begin`, `move` and `end`. Tell `begin` whether the press hit the marker. `cancel` clears gesture ownership without updating the camera. The factory is headless and has no DOM listeners; its accessors read current inputs in the caller's reactive context. The demo uses Solid Primitives for resize observation and window pointer listeners, tracks pointer ids, and cancels on blur and disposal. It creates no timers or pointer capture.

The GPU text source supplies page outlines, page aspect, inverted Y and document clipping. Its marker uses the axis-aligned bounds of the camera corners. This extraction preserves and clips the actual rotated polygon and adds grab-offset dragging. The PSD source supplies the image-preview approach and keyboard centering. Its GPU preview reuses resident display tiles and mounts only while the navigator is expanded. The demo uses one shared TypeGPU renderer for the main document and overview artwork. The orange viewport marker remains SVG. Both use the headless overview transform, and the main camera and its corners use the same affine projection. An image application should retain resident tile reuse and the collapsed-rendering gate.

## Accessibility

The overview is a named native button. Tab focuses it, arrow keys move the center by 60 document units, and Enter or Space centers the document. Escape ends a drag at its current position. The rotation toggle exposes its pressed state, and both controls have visible keyboard focus. A touch action rule prevents page scrolling during navigation. Neither hover nor color perception is needed to find the outlined marker.

The preview hides instructions and status text. Icon buttons retain accessible names on the interactive page.
