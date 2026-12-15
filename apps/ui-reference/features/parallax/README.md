# Parallax layers

Parallax layers suggest depth by moving foreground planes farther than background planes. The composition stays in one frame. It does not scroll a document or rotate a real 3D camera.

## Interactions

Move the mouse or a hovering pen across the frame. The planes move in the opposite direction, with depths of 0.2, 0.5 and 1.0. Leaving the frame eases them back to centre. A finger or pen touching the frame also changes the offset; lifting returns it to centre. Vertical touch scrolling remains available and may cancel pointer movement.

Enable tilt requests orientation access where the browser requires permission. The first valid sample becomes zero on both axes, so holding the phone at an angle does not start the scene leaning. Later samples move relative to that baseline. If either axis changes by more than 30 degrees, that sample establishes a new zero. Existing displacement then eases back rather than snapping. Rotating between portrait and landscape or resuming after a gap in samples also re-calibrates. Disable tilt restores pointer input. If the device sends no orientation samples for a second, pointer input takes over automatically.

The scripted story moves a mouse around the frame. It cannot tilt a physical device; use the toggle on a supported device to try calibration.

## How to build it

Copy `createParallaxMotion.ts` for the input calculations and `createParallaxScene.ts` for the Solid binding. Neither imports the visual-effects package or WebGL. Create one controller for the scene, feed normalized pointer coordinates or orientation samples, and step it once per animation frame. Every plane reads that same offset and multiplies it by its own depth.

The extraction keeps the original 0.1 per-axis friction and 10% scaling. Each frame advances the current displacement by a tenth of the remaining distance. This is exponential settling without a fixed duration, and it runs faster on higher refresh-rate screens. Clamp displacement before applying depth. Options support independent axis friction, scaling, inversion and axis swapping; portrait gyro input swaps beta and gamma automatically.

The demo measures the frame rather than the browser viewport so gallery tiles behave independently. Each plane has a visibility observer. When none intersects the viewport, it stops the shared frame loop and releases pointer and gyro listeners. Reduced motion uses the same pause path. Cleanup cancels pending frames without writing signals.

Calibration deliberately differs from the source. The original calibrates Y by default but leaves X absolute, and compares normalized angles against a threshold of 100. Here both axes use the first sample as zero, the threshold is explicitly 30 degrees, and re-zeroing happens on that sample. The source's delayed calibration timer and motion-root publishing are unnecessary for this standalone scene and are omitted.

## Accessibility

The planes are decorative and never hide information or commands. They stay static when `prefers-reduced-motion` is enabled, including when the preference changes while the demo is open. The tilt button is disabled in that mode.

The tilt toggle is a native keyboard-accessible button with a visible focus indicator and a pressed state. Pointer movement has no keyboard equivalent because it performs no action. All meaningful content must remain readable without movement, orientation sensors or permission. Touch input preserves vertical page scrolling.

Preview planes contain placeholder content without depth labels. Pointer guidance and gyro controls remain available on the feature page and are hidden in previews.
