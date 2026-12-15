# Transform box

A transform box surrounds the selected object with handles for resizing and rotation. Its outline describes the object's local axes. The separate knob turns it around its centre. Photoshop calls the broader operation Free Transform; this example covers move, resize and rotation, without skew or perspective.

## Interactions

Select either grey rectangle with a mouse, finger or pen. Drag a corner to resize on two independent axes, or an edge midpoint to resize on one axis. The opposite corner or edge stays anchored, even after rotation. Ratios clamp to 0.02–50 relative to the starting size, so crossing the anchor shrinks without mirroring. There is no aspect-ratio lock, matching both source implementations. Shift does not alter resize.

Drag the selected body to move it. Shift locks whichever movement axis has the smaller displacement. Drag the knob to rotate around the centre; Shift rounds the rotation delta to 15° increments relative to the starting orientation. Midpoints disappear when their edge is shorter than 24 screen pixels. Handles are 8 px across, the rotation knob sits 28 px away, and hit tolerances remain constant as the view scale changes.

Every move previews from the press snapshot. Release saves once; a click without a change saves nothing. Escape, Cancel, releasing over Cancel, pointer cancellation, lost capture and window blur restore the starting box. Another pointer cannot move or finish the active gesture. Reset restores the demo. Empty canvas does nothing; marquee selection is a separate pattern.

## How to build it

Copy `createTransformBox.ts`. Create it under a Solid owner with an initial oriented rectangle and an optional `onCommit(after, before)` callback for one undo entry. Supply positive dimensions, document-space pointer coordinates and a positive zoom measured in CSS pixels per document unit. Bind `begin`, `move`, `end` and `cancel` to your input adapter. `select` replaces the box and discards an unfinished preview. Read `box` and `active` to render; `boxHandles` supplies the same positions that `hitTransformBox` tests. The latter resolves rotation knob, corners, midpoints, body, then empty space. Test the overlay before other shapes or a marquee.

The SVG editor supplies opposite anchors, centre rotation, the scale clamp and the transaction boundary. Tanki supplies screen handle dimensions, hit priority, axis constraints and angular snapping. Tanki's corners edit polygon vertices and its midpoints insert vertices; this extraction instead uses rectangle resize handles. The extraction adds oriented local-axis resizing and keeps only flat rectangles, removing document storage and selection dependencies. Solid Primitives owns the demo's window listeners and resize observation. Disposal releases pointer capture without writing signals.

For a hierarchical SVG document, keep the source editor's adapter: exclude selected descendants when an ancestor is selected, compute the world transform once, then apply `inverse(parentWorld) × worldDelta × parentWorld × local` to each top-level selected element. Skip singular parent matrices. This flat-box controller does not walk a tree or approximate skewed shapes as rectangles. Group bounds, multi-selection, undo history and parent transforms stay in the host editor.

## Accessibility

The canvas is focusable and describes the gestures. Escape cancels while it owns focus; native Cancel and Reset buttons also support keyboard activation. The saved count uses a polite live region. Touch scrolling is suppressed only over the canvas, and pen input uses the same pointer path without requiring hover.

This example has no keyboard-only move, resize or rotate controls, matching the extracted gesture scope. A production editor should provide labelled position, size and angle fields alongside these handles. The 8 px visual handles and source hit radii are small for touch; a touch-focused editor should enlarge hit areas and define an overlap policy while preserving the documented hit priority.

The gallery and storyboard hide instructions, status text and reset controls. Placeholder bars stand for item names; short identifiers keep selection and reordering readable. Full accessible names remain on the interactive elements.
