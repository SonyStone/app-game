# Floating button with fan menu

Previews keep the disc and short command labels. Gesture instructions, brush readouts and the auxiliary sliders appear only on the feature page.

A small disc floats over the workspace. It keeps frequently used commands close to the hand without a permanent toolbar. AssistiveTouch, quick balls and floating action button speed dials share this shape, though their command sets differ.

## Interactions

Tap the disc to open or close four commands. Each command reports its name and closes the fan. The demo's Undo and Redo only report selection; there is no document history here. Drag the disc with mouse, touch or pen to place it anywhere on an inset track. Try the top-left corner: the fan opens diagonally into the remaining space and grows its radius.

Movement beyond 10 px before the 380 ms hold carries the disc. Hold still instead to arm adjustment. After another 8 px of travel, vertical movement locks to brush size and horizontal movement locks to opacity. Up increases size; right increases opacity. The axis stays locked until release. A held release never opens the menu. Escape or pointer cancellation restores the values and position from before the gesture.

Paint also moves the disc away from a lingering hovering pen. `createPebble.ts` waits 280 ms when the pen is within a band around the resting disc, cancels that wait when the pen reaches the disc itself, and returns home when the pen moves far away. It does not measure velocity: a direct approach avoids dodging by entering the target before the dwell expires. This tile omits hover dodge so carrying and scrubbing remain easy to follow. An extended story can exercise it with `use('pen', { hover: true })`.

## How to build it

`placement.ts` stores two fractions of a rectangle inset by the disc radius plus a margin. `placementPoint` maps those fractions into the current view; `placementAt` clamps a dragged point back onto that track. A view too small for the track collapses it to the middle. The extraction reduces Paint's 72 px disc to 44 px and omits persisted-format migration, mirroring and dodge helpers.

`fanLayout.ts` is the source's independent ring solver with application presets and sheet placement removed. Each ring starts beyond the previous one. It scans the visible arc in one-degree steps, then grows by 4 px until the requested arc spacing fits. Full rings spread over the visible arc; compact rings use just their requested spacing. On an impossibly small view the original fallback does not guarantee containment. A production menu should switch to a list or sheet at that point.

`createFanGesture.ts` extracts the decisions from `Pebble.tsx` and `tapOrHold.ts` into a headless single-pointer controller. The caller supplies coordinate conversion, capture, placement and value updates. Timers belong to the Solid owner; disposal clears them without signal writes. The demo uses Solid Primitives for window listeners and element sizing, and releases native capture on cancellation and disposal.

`scrub.ts` preserves Paint's value mapping. Size uses logarithmic travel so each doubling takes equal distance. Opacity uses linear travel. Near an edge the remaining range compresses into the available pixels in that direction, keeping both limits reachable. Logarithmic ranges require positive bounds; both scales require a nonempty range.

## Accessibility

The disc and commands are native buttons. Enter or Space toggles the fan, Tab reaches its commands, and Escape closes it and returns focus to the disc. Hidden commands are inert. Arrow keys move a focused disc; Shift increases the step. Labelled range inputs provide keyboard and assistive technology alternatives to both hold gestures. The readout announces current values, and reduced-motion preferences disable the fan transition. The command group uses ordinary button navigation rather than promising ARIA menu arrow-key behavior.
