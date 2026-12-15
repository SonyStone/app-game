# Scrubbable number field

A number field doubles as a relative slider. Drag sideways to explore values without leaving the inspector; tap to enter an exact number. After Effects calls this hot text, Blender uses virtual sliders, and Krita uses slider spin boxes.

## Interactions

Pressing with mouse, touch or pen suppresses the caret and keyboard. Moving at least 3 px horizontally starts a scrub. Releasing inside that dead zone focuses and selects the text instead. Keyboard focus also enables text entry.

Size doubles every 50 horizontal pixels. Opacity crosses its bounded range in 240 px and fills a bar. Angle wraps into [0, 360). Moving above or below the field reduces subsequent horizontal movement by `1 / (1 + away / 60)`, after a neutral band one field-height from its centre. Shift multiplies motion by ten. Vertical movement alone never changes the number.

The Saved line stays fixed during a drag and updates once on release. Escape, pointer cancellation, lost capture and window blur discard the draft. Enter or leaving text entry commits a valid number; Escape discards it. Blank and invalid entries restore the saved value. A comma decimal separator is accepted. Arrow Up/Down change one step, or ten with Shift, using the current typed value when valid.

## How to build it

`createScrub.ts` returns input bindings, displayed value, fill fraction and editing, scrubbing and pending accessors. Spread `input` onto a text input, give it an accessible label and `touch-action: none`, then draw the optional fill behind it. Bounds must be ordered, the step positive, and logarithmic values positive.

Supply `value` as an accessor to saved state. Use `onInput` for transient preview and `onCancel` to restore that preview. Save only in `onChange`; update the saved state before its promise resolves. Returning false or rejecting refuses the save. Pending saves lock editing. The controller releases pointer capture on owner disposal and ignores later promise completion; it cannot abort persistence already started by the caller.

The extraction combines Paint's pen dead zone, incremental fine control, logarithmic mapping, wrapping and noise-free rounding with PSD's separate draft and asynchronous refusal handling. Event listeners use Solid Primitives and dispose with the owner. Pointer capture keeps movement local to the initiating pointer. Raw movement accumulates without rounding until display, so small movements eventually reach a step.

### Related variant

The precision ladder in `packages/ui-components-examples/breadcrumbs/number-precision-drag-input.tsx` is a separate pattern for a later entry. Dragging vertically chooses a row of discrete increments, then horizontal ticks apply that increment. This demo uses continuous distance-based fine control and does not extract the ladder.

## Accessibility

Each input is a labelled spinbutton with its current value and optional minimum and maximum. Tab focuses text entry; arrows step, Shift accelerates, Enter commits and Escape cancels. The bounded fill is decorative. No operation requires dragging. Focus and active outlines remain visible, and movement follows input immediately without a transition.

Previews keep the three numeric fields and their fills. Placeholder bars replace property names; committed values, units and instructions stay on the feature page.
