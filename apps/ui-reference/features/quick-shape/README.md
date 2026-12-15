# Hold-to-snap shape

A stroke becomes a clean shape when its endpoint rests with the pen still down. Recognition replaces the loose geometry rather than adding a separate object. The pause lets drawing and shape creation share one gesture.

## Interactions

Draw a line or a closed ellipse using a mouse, finger or pen. Rest within 4 CSS pixels for 500 ms to recognise it. Small marks under a 24 px bounding-box diagonal and strokes that do not fit remain freehand. Lifting before the timer finishes preserves the freehand stroke.

After the snap, keep pressing and move to rotate and scale. A line pivots about its start; an ellipse pivots about its center. Hold Shift or touch the pad with another finger to constrain a line to 15° increments or turn an ellipse into a circle. Releasing the constraint restores the unconstrained proportions. Lift to finish, Escape to discard, or use Clear to start over. The detected-shape hint lasts through adjustment and briefly after release.

## How to build it

`createHoldToSnap({ holdMs, tolerance, recognise })` owns the rest timer and the drawing-to-adjustment transition. Feed it CSS-pixel points through `begin` and `move`, call `end` on release and `cancel` on cancellation. Connect `constrain` to Shift and extra touches. The optional `onChange` callback requests rendering. Call `dispose` when the owner unmounts; it cancels pending work without publishing reactive writes.

Movement outside a fixed rest anchor restarts the timer. Movement inside that radius does not. Once recognition succeeds, preserve the base shape and transform it from the resting endpoint to the current pointer. The demo paints at most once per animation frame and handles the final pointer position synchronously before release.

The extraction follows Paint's `createQuickShape`, `input.ts` hold detector and `shapeFit.ts`. Paint defaults to 500 ms, configurable from 250 to 1500 ms, with 4 px rest tolerance and a 24 CSS px minimum size. Its full recogniser supports lines, circular arcs, rotated ellipses and open or closed polylines, including triangles and rectangles. It repaints the stroke through the brush as one undo step, preserving pressure and tablet-axis profiles.

This small recogniser resamples by distance, fits lines with relative maximum and RMS error limits, and fits closed ellipses using their axis-aligned bounds. Initial rotated, narrow ellipses may be rejected. Arcs, polylines, persistence and undo belong to the full implementation. The GPU brush uses constant input pressure in this shape-fitting demo. Only one stroke is retained in this demo.

## Accessibility

The pad has an accessible name and a live recognition hint. Clear is a normal keyboard button; the focused pad accepts Escape and Shift. Freehand geometry has no equivalent keyboard gesture here. A production editor should also offer explicit line and ellipse tools with numeric position and size controls. Recognition changes geometry immediately, so reduced-motion users do not wait through a morph. Touch drawing disables browser panning only on the pad.

The gallery and storyboards hide instructions, reset controls and status text. The feature page keeps them for manual use. The painting uses the shared TypeGPU paper renderer with spaced, pressure-scaled elliptical dabs; the widget and its hit targets remain DOM/SVG.
