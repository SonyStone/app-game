# Sortable list

Drag an item to change its position in an ordered collection. A floating copy follows the pointer while a dashed gap shows where it will land. The neighbours move aside before release. Grid mode keeps the same order and wraps it into two columns.

## Interactions

- Press a row or card, move at least 5 px, then drag with mouse, touch or pen. The whole item is the hit area; the grip is a visual cue.
- In the list, the insertion cut is halfway across the gap between neighbours. Move the floating item's centre past the last item's trailing edge to append.
- In the grid, the left or right half of the nearest live cell chooses before or after. Empty trailing cells append. Moving the overlay centre outside the collection removes the gap; releasing there leaves the order unchanged.
- Release to commit the order. Escape or a pointer cancellation restores the original order.
- Use the list and grid icon buttons to switch layouts. This entry moves one item at a time; selection and group dragging belong to Multi-select.

## How to build it

`Demo.tsx` uses `createDnd` from the workspace `solid-dnd` package. Keep stable item IDs and pass the ordered items, container element and layout. Render `displayItems()`, binding each real item's `ref` and `onPointerDown`. Render the gap branch with its measured height and `ref`. Commit `onDrop` with `reorderItems`.

The package's `computeDisplayKeys` removes the dragged key and inserts a gap sentinel without mutating the saved order. The overlay captures the grab offset at drag activation, and insertion uses its centre rather than the pointer tip. Grid insertion measures live item rectangles so the gap's layout changes remain part of hit testing. Pointer capture transfers to a hidden proxy, keeping the drag alive when the source row unmounts.

FLIP moves the neighbours for 200 ms on `easeOutQuint`. The overlay itself follows input without interpolation. While FLIP runs the controller defers insertion updates, then probes again at the latest position. This demo renders the overlay in local coordinates to keep it within its preview box. It omits the playground's event log, animation controls and stacked selection ghost.

## Accessibility

The collection has list semantics and labelled items. Layout buttons expose their pressed state, and successful drops announce the item's new position. Escape cancels an active pointer drag. `touch-action: none` on each item reserves touch movement for sorting.

Keyboard reorder is missing from `solid-dnd` and from this demo. A production implementation needs a keyboard move command or Move up / Move down controls, focus restoration and announcements for pickup, movement and cancellation. The layout buttons alone do not make sorting keyboard accessible. Auto-scroll is also unavailable here: its export is commented out in `packages/solid-dnd/src/index.ts`. Keep this example small; long scrolling collections need that behaviour added explicitly.

The gallery and storyboard hide instructions, status text and reset controls. Placeholder bars stand for item names; short identifiers keep selection and reordering readable. Full accessible names remain on the interactive elements.
