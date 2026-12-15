# Multi-select

Choose several files, then move them together. Extended selection combines replacement, independent toggles and an anchored range. In a grid the range is a rectangle, rather than a slice through reading order.

## Interactions

- Plain press replaces the selection. Cmd or Ctrl toggles one file. Shift selects the rectangle from the anchor to the pressed file. Shift takes priority when several modifiers are held.
- Set and toggle update the anchor, marked by a small dot. Range selection keeps it fixed. A second Shift-click moves only the far end and can shrink the rectangle.
- Select mode makes taps toggle files. Range mode makes taps extend the rectangle. Turn either mode off to return to plain selection. These controls work without a keyboard.
- Drag a selected file to move the group that was selected when the pointer went down. Drag an unselected file to move only that file. The demo snapshots that cohort before applying the press selection, so a plain press can replace the visible selection without losing the group drag intent.
- Move 5 px to start dragging. The ghost shows one file and "+N more". Release over Folder to move the captured files; release elsewhere or press Escape to cancel the move. Selection changes made by the press remain after cancellation.
- Click Folder to move the current selection without dragging. Reset restores all nine files.

The Tanki canvas uses a related click rule: pressing a selected member preserves the group while a move is pending; a click without a move collapses it to the hit object. It distinguishes clicks from drags at 4 px. Shift toggles objects there rather than extending a grid rectangle, and dragging empty ground can draw a marquee. See `MapCanvas.tsx`; those canvas rules are not the file-grid contract here.

## How to build it

`createFileSelection.ts` composes `createSelection` and `createDragSensor` from `solid-dnd`. The package is the reusable implementation; this small adapter adds explicit selection modes and a folder drop. Keep the grid column count aligned with CSS, here always three.

`getSelectionMode` chooses set, toggle or range. `applyRange` covers a linear list; `applyGridRange` covers all cells inside the two corners. `createSelection` owns the selected keys and anchor. Do not implement repeated Shift-click as an additive union: the new rectangle replaces the previous one.

The adapter freezes the drag cohort at pointerdown using the same selected-member rule as `defaultDraggedKeys` in `createDnd`. It applies selection at pointerdown too, so releasing a modifier while the button is held cannot change the result. It deliberately uses the lower-level sensor because the composite currently calls `handleClick` with the pointerup event. The sensor owns pointer-id filtering, capture, Escape cancellation and cleanup. No global drag listeners or timers are needed here.

The ghost condenses the playground's `SortableOverlayItem` into a grey stacked card with a count. Folder hits use viewport coordinates, matching the sensor. A successful drop removes those ids from the grid and clears the anchor. There is no persistence or file-system operation.

## Accessibility

Files are native buttons with names and `aria-pressed`. Tab reaches each file; Enter or Space applies the current selection mode, including physical modifiers. This is a button group, not an ARIA grid with an unimplemented arrow-key contract. Select, Range and Folder provide keyboard and single-pointer alternatives to modifier clicks and dragging. A live status reports selected and moved counts.

All targets are at least 44 px tall. File tiles reserve touch gestures for dragging; the rest of the demo remains available for normal scrolling. Selection uses borders as well as shading, and the anchor has a separate dot. No timed animation is necessary; the ghost follows the pointer directly.

The gallery and storyboard hide instructions, status text and reset controls. Placeholder bars stand for item names; short identifiers keep selection and reordering readable. Full accessible names remain on the interactive elements.
