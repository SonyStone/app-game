# Virtualised tree

A long outline keeps its scrollbar and hierarchy while mounting only the rows near the viewport. This demo has 3,240 rows. The live rendered-row counter makes the saving visible, including when a branch opens. Virtualisation limits DOM work; this package still computes layout for the expanded hierarchy.

## Interactions

Scroll with a wheel, trackpad or finger. Click or tap a disclosure to expand a module. Taller files have a second line. Click a row to select it, Ctrl/Cmd-click to toggle, and Shift-click to extend a range. Shift with Ctrl/Cmd adds a range.

Up/Down walk expanded rows, including rows that have no DOM element yet. Right opens a branch or enters its first child; Left closes it or goes to its parent. Enter toggles a branch. Space selects. Home/End go to the first/last sibling in the current group, matching Browser Atlas. Shift extends selection during navigation. This sibling-scoped Home/End policy differs from the usual whole-tree convention.

## How to build it

Use `createVirtualNestedList` from `@app-game/solid-virtual`. Pass stable objects, direct children and expansion state. Its recursive windows distinguish a row's `ownHeight` from the `height` of its entire expanded branch. Traverse the returned windows, position each mounted row at its absolute `top`, and give the spacer `totalHeight`. An ancestor whose descendants intersect the viewport need not render its own offscreen row.

The demo uses `createDynamicHeight` and connects `setElementRef` to each own row. The package measures these rows with ResizeObserver. If you instead render children inside the measured item wrapper, connect `setChildrenRef` as well so descendants are excluded from the own-height measurement. When measured regions above the viewport change, the package adjusts scrollTop by their height difference. Disable native scroll anchoring to avoid double compensation. The demo's estimates match its 30/46 px rows; compensation matters when real content disagrees with estimates.

`createTreeKeyboardNavigation.ts` extracts the navigation rules from Browser Atlas, leaving out browser commands, undo and editing. The caller scrolls the destination into view before scheduling DOM focus for the next animation frame. The demo cancels pending focus on unmount. Keep logical navigation order separate from the mounted window.

`createTreeSelection.ts` retains stable-ID selection, range anchors, additive ranges and selected-root normalisation from Browser Atlas. Selected roots omit descendants of selected ancestors for commands such as move. Hidden selection is omitted from reads and pruned on the next selection change. The extraction uses an immutable signal notification around a synchronous Set because the reference app does not declare the source's ReactiveSet dependency. It tracks the whole selection rather than individual memberships.

Browser Atlas reconciles tree rows by ID across object refreshes. The nested virtualiser caches nodes in a `Map` keyed by the item itself and `scrollTo` uses object identity. Equal IDs on fresh objects do not preserve that cache or measurements. Reconcile refreshed data into stable objects before passing it to the package; use those same objects for `scrollTo`. Selection alone surviving by ID does not solve virtualiser identity.

## Accessibility

The scrollport is a labelled multiselect tree. Rows expose treeitem roles, level, sibling position, sibling count, selection and branch expansion even though most siblings are unmounted. Rows use roving focus; the scrollport is also a keyboard entry point when the focused row has scrolled out of the window. Disclosures have a 28 px pointer target and keyboard equivalents on the row. Touch keeps native vertical scrolling. A fully virtualised tree cannot expose unmounted row text to assistive technology search; provide application search or a nonvirtual view where that is required.

The gallery and storyboard hide instructions, status text and reset controls. Placeholder bars stand for item names; short identifiers keep selection and reordering readable. Full accessible names remain on the interactive elements.
