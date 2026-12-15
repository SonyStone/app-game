# Colour picker

A colour picker links a visual colour space to exact inputs. The square edits HSV saturation horizontally and value vertically, while the separate strip edits hue. RGB, HSV, HSL, hex and swatches all describe the same colour.

## Interactions

Click the swatch to open a contained popover. Drag in the square or hue strip with mouse, touch or pen. Choose RGB, HSV or HSL to reveal three linked channel tracks and numeric fields. Hex accepts `#rgb` and `#rrggbb` on change or blur. Invalid or empty text restores the current colour. The opening swatch resets the draft.

Tracks respond to all arrow keys in 1% increments, or 10% with Shift. The square uses Left/Right for saturation and Up/Down for value, with the same increments. This keyboard support is added in the extraction; the source square has no direct keyboard handling.

Changes preview immediately in the trigger. Saved remains fixed until Apply, closing with the trigger, or a real outside press commits the session. Escape restores the opening HSV state and returns focus to the trigger. A grey or black edit preserves the previous hue, so restoring saturation does not unexpectedly turn red.

## How to build it

`createColorModel` owns HSV and derives RGB, HSL and hex rather than synchronizing four stores. `setRgb` and `setHex` retain hue for achromatic conversions; explicit HSV or HSL hue edits can change it even at zero saturation. Conversion channels remain unrounded until hex output or field display. Begin snapshots the complete HSV state. Preview through `onInput`, save one undo entry through `onCommit`, or cancel to restore the snapshot. Create it inside a Solid owner; the initial hex must be valid. Setters clamp channel ranges and ignore non-finite values.

`createTrack` returns element bindings for pointer capture and keyboard increments. Supply current normalized coordinates and `onInput`; use `square: true` for upward-positive Y. Bindings ignore unrelated pointers, release capture on pointerup, cancellation and owner disposal, and use `touch-action: none`. A canceled pointer stops the gesture at its last preview; cancel the colour session to roll it back. The demo uses Solid Primitives for the outside listener.

The source `ColorPopup.tsx` places a fixed popup in a portal mounted under the nearest themed `.app-root`. That escapes inspector clipping while inheriting CSS variables. It dismisses on outside press or Escape, and callers group its live changes into one undo operation. This extraction makes cancellation explicit and deliberately uses an absolutely positioned, contained popup so multiple gallery tiles remain independent. In an application, add viewport-aware placement and an owned dismiss listener around the same headless model.

Paint's eyedropper and recent-colours strip are separate entries or concerns. This picker does not sample pixels, store history, edit alpha, accept CSS paint keywords, or expose the source's palette utilities.

## Accessibility

The trigger reports expanded state and identifies its nonmodal dialog. Opening focuses the square; explicit close and Escape return focus to the trigger. Outside dismissal leaves focus at the clicked destination. The square is a labelled focusable group with current saturation/value in its accessible name; separate HSV channel sliders and exact fields expose each dimension individually. Tracks report their value, limits and channel name. Model selection uses a native select. Every draggable control has a keyboard alternative and a visible focus outline. Updates follow input without animated interpolation.

Previews show the swatch, colour tracks and editable values. Model selection, restore, instructions and committed-colour status stay on the feature page; the apply button uses a checkmark.
