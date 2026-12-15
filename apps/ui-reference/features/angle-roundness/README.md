# Angle and roundness control

This compact brush-tip editor combines orientation and aspect ratio. The arrow points along the major axis; the two dots lie on the minor axis. A filled brush impression and numeric readouts make small changes visible.

## Interactions

Drag the arrow around the centre to rotate the tip. Zero degrees points right; positive angles turn counterclockwise and wrap at 360. Drag either dot toward the centre to flatten the ellipse, or outward to make it circular. Roundness stays between 1% and 100%.

Roundness follows the rotated minor axis. At 45°, drag diagonally down-right or up-left. Movement parallel to the arrow does not change roundness. The story rotates first, then flattens at that angle so this distinction is visible.

Mouse, touch and pen share pointer handling. Only the pointer that started a gesture can move or finish it. Release keeps the current values. Escape, pointer cancellation, lost capture or window blur restore both starting values.

## How to build it

Create `createAngleRoundness` under a Solid owner and provide a geometry callback returning the centre and major radius in CSS pixels. Bind `angleHandle` and `roundnessHandle` to focusable elements. Render the returned angle and roundness accessors in the outline, readouts and preview. The factory owns its window listeners and releases pointer capture on disposal without writing reactive state.

The original ABR viewer control supplies the geometry: negate screen Y in `atan2` for orientation, and project the centre-relative pointer onto `(sin(angle), cos(angle))` for roundness. Take the absolute distance, divide by the major radius, convert to percent and clamp. The extraction adds ownership and cancellation, integer angle wrapping and keyboard bindings.

Keep the plane at least 160 × 160 CSS pixels rather than shrinking it with its container. This demo uses a 48 px major radius and a 68 px arrow length. Its transparent 24 px hit regions surround small visible dots. At very low roundness, the two targets stop 16 px from the centre and a dashed axis connects them; the ellipse still shrinks to its true percentage. Preserve the initial grab offset so this target spacing does not jump the value on press. Below the minimum available space, a host should offer numeric fields or scrolling instead of scaling the plane down.

## Accessibility

Each target is a labelled, focusable slider with its numeric range and value text in degrees or percent. Arrow keys adjust by one; Shift adjusts by ten. Home and End select the range endpoints. Angle wraps while roundness clamps. The two roundness handles expose the same value from either side.

Visible focus rings identify the active target. Native touch scrolling is disabled only on the gizmo. Changes follow input immediately, with no decorative animation or reduced-motion exception needed. Number readouts and the filled preview supplement the thin outline.

The gallery and storyboards hide instructions, reset controls and status text. The feature page keeps them for manual use. The painting uses the shared TypeGPU paper renderer with spaced, pressure-scaled elliptical dabs; the widget and its hit targets remain DOM/SVG.
