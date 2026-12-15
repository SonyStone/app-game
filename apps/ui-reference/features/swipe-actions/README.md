# Swipe actions

Swipe actions put commands behind a list row. The foreground slides aside while the row keeps its place in the list. iOS Mail calls this swipe to reveal; SwiftUI exposes leading and trailing actions through `.swipeActions`. Swipe-to-delete is the familiar single-command version. Material swipe to dismiss is a neighbour: dismissal removes the item, while this pattern stops with buttons exposed.

## Interactions

Swipe a layer left with a mouse, finger or pen. A release strictly past half the 112px action width snaps open; exactly half or less snaps closed. Drag an open row right to close it. Overshooting the actions adds resistance at 0.3 of the extra distance. There is no full-swipe deletion.

The first move beyond 6px locks the gesture. Horizontal movement reveals actions. Vertical movement scrolls an overflowing list; if the list does not overflow, it reorders instead. A grip starts reorder mode regardless of axis. This small demo moves the row on release; [Sortable list](../sortable-list) covers sorting in depth.

A swipe may start on a checkbox or label. A plain checkbox click still toggles it, but a drag must not toggle it on release. Opening another row closes the first. The visible ellipsis button toggles the same actions. Lock reports the chosen command; Delete removes the row. Escape closes revealed actions before an enclosing panel handles Escape.

Neither the source nor this demo measures velocity. A short fast flick snaps back. Keep that distance-only rule when copying this example; adding a velocity override changes the gesture contract.

## How to build it

`createSwipeRow` extracts the axis decision, half-width snap and overshoot resistance from `apps/paint/src/variants/puck/LayersCard.tsx`. Share a single revealed row id across factories. Each row owns only its current pointer session and temporary horizontal offset. Its returned props belong on the moving foreground, including when controls are nested inside it.

Measure the action strip at press time. Record the settled offset as the drag base so closing an open row uses the same threshold. The first horizontal move closes any other row. Capture the initiating pointer, ignore other ids, and distinguish cancellation from release. Cancel restores the settled state. Remove listeners and release capture on disposal without writing reactive state during cleanup.

This extraction uses Pointer Events and owned Solid Primitives listeners instead of Paint's `pressHandlers`. The demo uses CSS pixels rather than Paint's scaled layout units, two actions rather than three, and an 180ms CSS snap. It uses `touch-action: none` and explicit vertical scrolling so synthetic story input and real touch take the same axis path. This means native scrolling inertia is not provided. The factory reports reorder displacement to the caller; it does not implement sortable previews.

## Accessibility

The actions button provides the keyboard path: focus it and press Enter or Space, then Tab to Lock or Delete. Closed action strips are inert. Escape closes the strip and returns focus to its button when focus was in the actions. After deleting a row, focus returns to the list. Reduced motion disables the snap transition.

Keep visible buttons even when users learn the swipe. Do not make a destructive action depend on a hidden gesture or release distance alone. The grip here demonstrates pointer reordering only; use the Sortable list entry when keyboard sorting is required.

Layer names use placeholder bars. Lock and Delete use named glyph buttons; gallery previews hide the command status footer.
