# Value ladder

A value ladder opens a vertical list of increments while a number is held. Moving up chooses coarse steps; moving down chooses fine steps. Horizontal movement changes the number with the selected precision. This is useful for coordinates and other editor properties whose range is too wide for a fixed slider.

## Interactions

Press either field with a primary mouse button, pen tip or finger. A middle mouse press also works. The ladder opens near the pointer and shifts inward at the inspector's edges. Each complete 10 px horizontal movement adds or subtracts the highlighted step. Smaller movements accumulate. Moving vertically selects another row even while the pointer is beside the popup. Vertical movement alone does not change the value, and switching rows never rescales earlier changes.

Release to keep the result. Saved shows the last committed value until release. Escape, pointer cancellation, lost capture, window blur or viewport resize restores the value at the initial press. Position clamps to -1000 through 1000; Scale clamps to 0 through 100. Reversing at a bound immediately starts changing the value again.

## How to build it

Create `createValueLadder` within a Solid owner with a controlled `value` accessor, an `onInput` preview callback, optional `onCommit`, and optional ordered numeric bounds. Supply finite initial values within those bounds. `begin(point, box, pointerId)` opens the ladder, `move` applies ticks, and `finish(pointerId, true)` restores the initial value. Coordinates must share the positioned box's origin. `position` exposes popup coordinates and row height; `row` identifies the highlighted increment. `change` applies a bounded typed or keyboard edit outside an active gesture.

The caller renders the elements and owns pointer capture. Use Solid Primitives for owned listeners, filter every pointer event by its ID, release capture on unmount, and never update signals from cleanup. The demo keeps the ladder inside the inspector, which also prevents gallery clipping. Row heights shrink if the available box is short. The popup has no pointer hit targets because capture routes movement back to the field.

The extraction comes from `number-precision-drag-input.tsx` and its primary-button companion. It replaces imperative popup mounting and asynchronous positioning with headless state and synchronous box geometry. It fixes the original unused `min` and `max` options with numeric value bounds and restores the press value on cancellation. It also replaces asymmetric `ceil` ticks with accumulated complete ticks in both directions. Decimal rounding removes floating-point display noise.

## Accessibility

Both controls are labelled native number inputs. Tab into a field to type an exact number; Arrow Up and Down change by one, or ten with Shift. Native input bounds expose the valid range. The precision popup is decorative and hidden from assistive technology; keyboard users can perform every numeric edit without dragging. Escape restores an active pointer gesture. Focus remains visible, and changes follow input with no animation.

Previews keep the numeric inputs and precision increments. Placeholder bars replace property names; live/committed readouts and instructions stay on the feature page.
