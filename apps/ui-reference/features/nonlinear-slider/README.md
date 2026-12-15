# Nonlinear slider

A nonlinear slider gives useful small values more track space while still covering a large range. The Photoshop brush-size curve used here reaches 102 px at 50.5% of the track, 200 px at 75%, 500 px at 90%, and 5000 px at the end. Each interval is a straight segment. It is often called logarithmic or perceptual, but these explicit breakpoints define a piecewise-linear scale.

## Interactions

Drag the two native sliders over the same distance and compare their values and brush dots. Both cover 1–5000 px. The dots use a shared 1:50 diameter scale, with a one-pixel minimum so the smallest brush remains visible. Reset returns both values to 1 px.

Mouse, touch and pen use the browser's range control. Arrow keys move through track positions; Home and End reach the endpoints. Equal keyboard increments produce different changes in brush size in different segments. Type a precise size in either number field and commit with Enter or blur. The thumb moves to the inverse-mapped position. Empty or invalid entry restores the current value; out-of-range numbers clamp. Typed decimals remain visible and are not snapped. Slider changes round to 0.1 px.

## How to build it

`createPiecewiseScale({ breakpoints, step })` copies and validates the points. Positions must span 0–1, and both coordinates must be finite and strictly increasing. It throws `RangeError` for invalid configuration or NaN input. Infinite and out-of-range inputs clamp to the endpoints.

`valueAt(position)` interpolates an unrounded value; `positionAt(value)` interpolates in the other direction. These are inverses within the range, up to floating-point precision. `snapAt(position)` maps, rounds to a zero-anchored step, and clamps again. `snap(value)` applies that rounding directly. Snapping is intentionally lossy and does not have an exact inverse.

The demo stores one value per control and derives the native range position through `positionAt`. Its 1000 track intervals match the original component. Exact typing can represent values between those intervals. The native thumb can only approximate their positions. The scale itself has no DOM, reactive state, listeners or lifetime requirements. A small pointer adapter drives untrusted storyboard events because synthetic events do not trigger native range behavior; real input keeps browser behavior.

The extraction combines the mapping from `packages/abr-brush/src/sliderCurves.ts` with rounding and clamping from `NonLinearSliderInput.tsx`. It adds validation and keeps raw interpolation separate from snapping. The source displays `Math.round(value)` in its number field even with fractional steps. This demo fixes that display gap locally; the original files are unchanged.

## Accessibility

Keep the range input native for focus, keyboard controls and touch behavior. Label the track and number field independently. Since the range stores position rather than brush size, supply `aria-valuetext` in pixels. Number inputs expose the actual value and bounds. Visible focus outlines identify the active control. The comparison uses numeric labels as well as dots, and updates immediately without decorative animation.

Previews compare the two tracks, numeric inputs and brush dots without window chrome or headings. Reset, scale annotations and explanatory labels stay on the feature page.
