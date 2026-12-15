# Anchored popover

Previews keep the anchor, arrow and placeholder card. Side controls and arrow measurements appear only on the feature page.

An anchored popover is a card attached visually to a button or object. The arrow explains which object owns it. Near an edge, the card moves inward or opens on the other side while the arrow continues pointing toward its anchor.

## Interactions

Drag the grip beside the anchor dot using a mouse, touch or pen. The dashed box is the placement viewport. The card prefers below by default; use Prefer to try above, right or left. The preferred side wins whenever it fits. Otherwise the opposite side wins if it has more room. Equal space keeps the preferred side. The helper never switches to a perpendicular side.

At the left and right edges, the card shifts and its arrow slides along the facing edge. Its base stops before the rounded corners, so at an extreme corner it points toward the anchor without exactly reaching its center. At the bottom edge, the default card flips above. If neither side has room, it uses the roomier side and shifts into the box, possibly overlapping the anchor. The grip stays above the card so it remains draggable.

Click Anchor to toggle the card. Escape within the demo closes it. Focus the grip and use arrow keys to move the anchor in 2.5% increments, or Shift+arrow for 10% increments. Resizing the box or the card recomputes placement. Positions update immediately, without animating a flip across the anchor.

## How to build it

Copy `placePopover.ts`. Supply an anchor rectangle, measured card dimensions and viewport rectangle in the same CSS pixel coordinate system. Insets belong in the viewport rectangle. The result gives the card's top-left coordinates, resolved physical side and arrow center along the facing edge. `gap` includes the arrow protrusion. `arrow` is the arrow base width. The demo uses a 12 px gap, 12 px radius and 16 px arrow base with an 8 px protrusion.

Compute the preferred side's available space and compare it with the measured card extent. Flip only when it cannot fit and the opposite has more room. Center on the cross axis, then clamp both coordinates inside the viewport. Finally compute the anchor center relative to the shifted card and clamp that offset between `radius + arrow / 2` and the far edge minus the same inset. If the edge is too short for those insets, the helper centers the arrow; hide or shrink it because a corner-safe arrow is impossible. Oversized cards pin to the viewport's near edge and overflow the far edge. Cap width and height and scroll the content before placing a production panel.

This combines three Paint implementations. Procreate's `placePopover` fits width, opens only below, caps content height and clamps the arrow to a fixed 22 px inset. Its component follows window resize and scrolls the content, but assumes a stationary anchor. Infinite's `Anchored` observes panel size and window resize. Below panels align their right edge to the anchor; beside panels prefer right whenever it fits, otherwise left, and can clear the whole toolbar instead of just the button. They keep below a 52 px top bar. Neither component explicitly tracks scrolling. The shared `placeBeside` tries below, then above when it clears the top controls, then places the bar inside the shape above the bottom controls. It returns a horizontal center rather than a left coordinate.

The extraction replaces those app-specific toolbar exclusions and alignments with an explicit viewport and symmetric side preference. It adds four-sided flipping, deterministic no-fit behavior and a radius-based arrow inset. It is pure geometry: no listeners, opening policy, portal or focus management. The demo uses Solid Primitives' element-size observer for the local box and card. Its anchor is already local state, so page scrolling moves the whole assembly together. A fixed or portalled implementation must remeasure on ancestor scroll, viewport resize and anchor movement; ResizeObserver alone cannot detect a rectangle moving without resizing. On mobile, decide whether the boundary is the layout viewport or the visual viewport around the keyboard and pinch zoom.

### CSS anchor positioning

CSS can handle the browser layout relationship. Give the trigger an `anchor-name`, associate an absolutely or fixed positioned card with [`position-anchor`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position-anchor), and position it using `anchor()` or `position-area`. [`position-try`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/position-try) combines fallback placement options and their ordering; `flip-block` and `flip-inline` can try the opposite side when the original placement overflows. These operate in logical axes, while this helper uses physical sides.

Those properties do not create an arrow or automatically keep its base outside rounded corners. An arrow still needs its own geometry and an offset clamp based on the radius and base width. Custom CSS using anchor coordinates and `clamp()` can express that calculation; switching to native placement does not remove it. CSS fallback declarations also do not by themselves reproduce this helper's shift and roomier-side rule. Set sizing and overflow rules deliberately, and check support in your target browsers. Native anchor positioning supplies layout, not open/close behavior or accessible semantics.

## Accessibility

Placement does not decide whether the content is a tooltip, menu, dialog or ordinary region. Choose semantics from the content and interaction. This demo uses a labelled, nonmodal region with no focusable content, plus a native toggle button with `aria-expanded` and `aria-controls`. Its decorative arrow is hidden from assistive technology. Focus stays on the trigger or grip, and Escape closes without moving focus.

Interactive production cards need an intentional Tab order, an accessible name and a dismissal policy. Move focus into a dialog when appropriate and return it to its trigger on dismissal; do not trap focus in a simple nonmodal information card. The grip has keyboard movement so dragging is optional. Pointer capture follows only the starting pointer id, handles cancellation and blur, and releases on disposal without writing reactive state.
