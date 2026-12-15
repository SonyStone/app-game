# Collapsing breadcrumbs

The boundary switch uses an arrow icon. Previews keep the breadcrumb labels and ancestor menu, and hide the destination readout.

A breadcrumb trail describes a place in a hierarchy. When it runs out of width, a contiguous part of the path moves into an ellipsis menu. Collapsing from the start keeps the local destination visible; collapsing from the end keeps the root visible. Priority+ navigation is a neighbour, but chooses destinations by priority rather than preserving a hierarchical path.

## Interactions

Drag the box's right handle narrower and wider with a mouse, finger or pen. Crumbs disappear and return as their measured widths fit. Focus the handle and press Left or Right for the same resize in five percent steps. The direction button switches the collapse boundary.

Click the ellipsis to see hidden crumbs in their original order. Selecting a crumb updates the destination readout; this reference does not leave the page. The real application should use destination links. One crumb always remains visible. At widths smaller than that crumb and the ellipsis, the minimum takes precedence over fit.

## How to build it

`createOverflowList` takes reactive items, collapse direction, minimum visible count, container and measurement elements. Render inert, invisible copies of all labels and the overflow trigger using exactly the same typography and padding as the live buttons. Supply the gap separately. ResizeObserver from `@solid-primitives/resize-observer` tracks these stable elements and disconnects with the owning component. Labels changing width, including after font loading, trigger another measurement.

The pure `visibleCount` calculation first checks the full path without an ellipsis. If it does not fit, reserve the trigger and gaps and take the largest contiguous prefix or suffix that fits. Return visible and hidden arrays in original order. Independent measurements avoid a rendered partition changing the inputs to its own fit decision. There is no frame loop, debounce or RxJS bridge.

The source is `packages/ui-components/breadcrumbs/breadcrumbs.tsx`. Its shrinking spacer reports actual rendered fit. Halving steps converge across animation frames, with shrinking allowed to make the final decision to avoid oscillation. The extraction replaces that search with measured widths and keeps the source's 150 ms popup entrance. The adjacent `overflowList.tsx` was empty. The source had no configurable minimum, showed only a count for end collapse, and lacked menu roles, expanded state, keyboard navigation and Escape focus return. Its repartition animation frames also had no cancellation on unmount.

## Accessibility

The path is an ordered list inside a labelled navigation landmark. The current page uses `aria-current="page"`. The ellipsis is a button with `aria-haspopup="menu"`, `aria-controls` and a string `aria-expanded` state. Opening moves focus to the first menu item. Up and Down wrap through entries; Home and End reach the ends. Enter or Space activates a focused item. Escape restores trigger focus. Tab closes the menu and continues the normal tab order. Outside pointer presses and leaving the demo by keyboard close it too.

The measurement copies are inert and hidden from assistive technology. Reduced motion removes the entrance animation. In an application with URL destinations, render links as the breadcrumb and menu items while preserving these focus and keyboard contracts.
