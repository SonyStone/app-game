# Live tile

A live tile is a launch target that can show changing content before you open it. Windows Phone and the Windows 8 Start screen used flat, square-edged tiles at several sizes. Pressing near a corner tips that corner inward; pressing the centre sinks the whole tile.

## Interactions

Press any tile with a mouse, finger or pen. The initial press position determines the tilt, and release, cancellation or leaving restores the flat face. The demo reports activation below the grid rather than navigating away. Tab focuses each tile; Space or Enter gives centred press feedback and activates it.

The Live tile cycles three grey image placeholders. Each mounted tile samples its own period between five and nine seconds, so a real grid does not switch all previews together. A single image stays still. The folder tile shows four miniature pages and a page count. Opening it with a morph belongs to the related shared-element transition.

## How to build it

`createPressTilt` accepts fractions between zero and one. Subtract 0.5, map vertical position to negative rotateX and horizontal position to rotateY, then multiply by 14 degrees. That is a maximum of seven degrees in either direction, matching the source implementation. Every press scales to 0.96. Keep rotation and scale on the tile itself so its grid footprint remains fixed.

Bind primary pointerdown to `press`, and pointerup, pointercancel and pointerleave to `release` with the same pointer id. Bind blur to unconditional release. Keyboard presses use the default centre point. The helper retains the initial press position rather than following movement.

`createSlideshow` returns current and previous indices plus its sampled period. Render incoming and outgoing previews in a clipped stack and slide them upward for 900 ms. Its owned timer stops for reduced motion and counts below two, cancels on unmount, and resets to the first preview when the count changes. The reduced-motion accessor belongs to the caller, so the helper can run without a DOM or media-query dependency.

The demo uses four columns and 1×1, 2×1 and 2×2 footprints to fit a small preview. The home page uses 4, 8, 12 or 16 cells across by viewport, with gutters one seventh of a cell and footprints up to 8×4. Folder faces use 2×2 miniatures, or 4×2 for wide folders. Preserve those proportions as the grid grows.

## Accessibility

Use native links for destinations and buttons for actions, with a persistent accessible name. The demo uses buttons and gives the folder a name including its page count. Decorative previews are hidden from assistive technology; automatic preview changes do not announce or move focus. Focus has a visible outline.

Respect `prefers-reduced-motion` at runtime. Here it stops preview cycling, removes transitions and suppresses rotation, while immediate scale feedback still identifies a press. Essential information must remain in the label or destination rather than appearing only in one timed preview.

The demo uses placeholder bars for tile labels and the folder count; accessible names retain their text. Its activation hint appears on the feature page and is hidden in previews.
