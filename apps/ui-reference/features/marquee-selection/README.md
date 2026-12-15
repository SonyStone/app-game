# Marquee selection

A rectangle grows from an empty-space press and selects items it crosses. Desktop file managers call it rubber-band selection; editors often call it box selection. A freeform lasso solves a similar task but follows a path instead of four straight sides.

## Interactions

Drag from the left gutter with a mouse or pen. Movement under 4 px stays a click; an unmodified empty click clears the selection. Once drawing starts, the rectangle follows the pointer. Hold near the top or bottom edge to scroll and keep selecting. Release commits the current set without a trailing click replacing it.

Shift adds hits to the selection held at press time. Cmd or Ctrl toggles hits against that same snapshot, so crossing a row repeatedly does not repeatedly flip it. Escape restores the snapshot and prevents the rest of that press from selecting anything. Pointer cancellation or lost capture also restores it.

Click a row to select it. Touch drags scroll natively and row taps select. Reset clears the selection and scrolls to the top.

## How to build it

`createMarquee` owns the pointer session, live rectangle, edge scroll loop and cancellation. Supply a viewport accessor, current selection accessor, selection setter, start-zone predicate and hit-test callback. Render its rectangle in the positioned scroll content. Coordinates include scroll offsets; keep the press origin fixed while scrolling moves the endpoint through the document.

The demo uses fixed 36 px rows and computes hits from row indices. This works with a virtual renderer because selection never queries mounted row DOM. A spatial editor can instead filter its model rectangles through `marqueeHits`, choosing inclusive intersection or full containment. All geometry must use the same coordinate space; transform viewport points into world coordinates for a zoomed canvas.

The tree source permits empty areas in unselected rows to start selection, but leaves selected row drags to the item move handler. This demo reserves a gutter and leaves all row presses to buttons. The Tanki editor also treats unselected map-covering ground shapes as empty space for drag purposes, while a click still selects the shape. Express that policy in `canStart` and the caller's click handler.

The extraction removes tree focus, anchor and lead policy. Consumers own keyboard selection and item moves. Edge scrolling uses a 24 px band, 20 px/second of speed per pixel inside it, capped at 1600 px/second. Disposal only releases resources; it does not invoke selection setters.

## Accessibility

Every row is a native button with `aria-pressed`. Tab reaches rows; Space or Enter toggles them without requiring a drag or modifier. A status region reports the selection count. The viewport can receive focus for Escape cancellation. Touch users keep native vertical scrolling and can tap rows. A production file list should add its usual arrow-key navigation and range-selection conventions through the related multi-select pattern.

The gallery and storyboard hide instructions, status text and reset controls. Placeholder bars stand for item names; short identifiers keep selection and reordering readable. Full accessible names remain on the interactive elements.
