# Off-screen indicator

A point of interest outside a map or camera view still needs a location cue. Its marker stays 34 CSS pixels inside the viewport and carries an arrow toward the real world position. Once the objective enters that inset area, the arrow disappears and the marker sits on the objective itself.

## Interactions

Drag the grey map with a mouse, finger or pen. The diamond begins beyond the right edge, the circle is visible, and the star lies down-left outside the map. Pan left to bring the diamond into view. Markers slide along the boundary as their projected positions change.

Focus the map and use arrow keys to move it by 30 px. Home or Reset restores the camera and marker lifetime. Fade starts a 1.2-second lifetime; markers fade linearly over the final 0.8 seconds. The dashed world targets stay visible after their markers expire.

## How to build it

`placeMarker.ts` contains the headless calculation extracted from `calloutsOnScreen` in Tanki's `KothRoute.tsx`. Pass a `worldToScreen` closure projecting one target, a viewport in CSS pixels, an optional inset, and `now` and `until` in seconds. The result contains `x`, `y`, `opacity` and, only when clamped, `edge` in radians clockwise from right.

Clamp the two projected coordinates independently. Compute `edge` from the original projected point relative to screen centre. Check `edge !== undefined` when rendering the arrow, because a right-pointing arrow has angle zero. The source regards the inset border as the boundary, so a target in the outer 34 px also gets an edge arrow.

The extraction bounds opacity to 0–1 after expiry and collapses the inset to the centre on undersized axes. It leaves the game clock, teams and marker kinds to callers. `Demo.tsx` supplies camera offsets and `createElementSize`, and keeps the overlay transparent to pointer input. Its window listeners follow only the pointer that began the drag and clean up on unmount.

## Accessibility

The map is a named, focusable region with keyboard instructions and a visible focus outline. Reset and Fade are native buttons. Diamond, circle and star glyphs distinguish points of interest without colour. The decorative overlay is hidden from assistive technology; the map has a descriptive accessible name. A production objective HUD should also expose destination names, bearings and status in an accessible list, rather than announce each pan update.

The map follows input immediately without inertia or an animated camera. Expiry changes opacity only. No essential action requires hover, and dragging works with touch and pen.

The gallery and storyboard hide instructions, status readouts and clear/reset controls. The feature page retains them for manual use. The shared `src/gpu/arena/renderer.ts` draws a light ground grid and plain obstacles with instanced TypeGPU SDF shapes, restrained shading and soft shadows. Actors are discs with heading notches; secondary actors use a warm colour. The widget stays in DOM/SVG. The SDF technique comes from `apps/tanki/src/damage/renderer.ts`; the scene objects and colours are generic.
