# Jog dial undo

Circle a small on-canvas pebble to travel through history. Counter-clockwise undoes; clockwise redoes. Each 24° notch selects one state, so returning to an angle returns to the same step until a history boundary is reached.

## Interactions

Land one finger in the band around the pebble, then circle without lifting. The ring appears through the finger, with ticks and a darker arc showing the accumulated turn. The pebble counts relative steps; the strip shows the selected absolute state. Lifting keeps that state and hides the ring.

Turning past either end forgets excess rotation. Reverse direction and the dial responds within the next notch instead of requiring the extra turns to be unwound. Movement inside the 16 px dead center is ignored. Motion resumes relative to the last valid angle after leaving it.

Pens pass through the gesture band. Contacts wider than 56 CSS px and touches within 600 ms of a pen on this surface are ignored. A second finger ends the rewind and dispatches a fresh press for the first finger at its current position. A host canvas can then handle both as a pinch. This demo does not implement canvas zoom. Undo, Redo and Reset buttons work with mouse, pen, touch and keyboard.

## How to build it

`createDial.ts` copies Paint's pure angle unwrapping and limit calculation unchanged, replacing only the imported Point type with a local type. Feed it client coordinates and a positive step in radians. Sample often enough that successive angles differ by less than half a turn.

`createRewind.ts` binds the dial to a supplied element and center with Solid Primitives listeners. It returns the active ring geometry. Supply an integer history index, a last index and an absolute selection callback. Keep the history and center fixed for a gesture. The demo uses a 24..100 px start band rather than importing Paint's pebble dimensions. The smaller gallery layout still leaves room for the band.

The extraction replaces Paint's undo/redo callback loops with one clamped index selection per move. This also avoids reading a Solid 2 signal immediately after writing it. The dial limit receives the steps actually applied. The initiating pointer ID owns moves and release; other previews cannot operate it. Down events and pen proximity are scoped to the supplied surface. Window listeners follow that pointer outside the surface, and dispose with the Solid owner. Cancellation and blur end the gesture without reverting history already selected.

Draw the ring in the same coordinate system as the center. Cap the visible arc just short of a full turn, while retaining the unwrapped angle internally. The linear counterpart is the History scrubber entry.

## Accessibility

Offer labelled Undo and Redo buttons with native disabled states at history boundaries. They provide keyboard and single-press alternatives to circling. The state counter is a polite live region. The ring, ticks and relative pebble count are decorative; the absolute selected state remains visible after release. There is no timed animation or momentum to disable for reduced motion.

Undo and Redo use ↶ and ↷ glyphs with accessible names. Gallery previews hide the absolute counter, reset button and instructions; the history strip and relative dial count remain visible.
