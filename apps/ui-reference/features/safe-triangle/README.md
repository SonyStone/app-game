# Submenu safe triangle

Previews keep category rows, submenu commands and the diagnostic triangle. The submenu has no repeated category heading. Instructions, triangle toggle and status readouts appear only on the feature page.

Hovering a category normally opens its submenu immediately. But a diagonal path into that submenu often crosses another category first. A safe triangle protects the submenu during that crossing. The demo draws the geometry because an invisible guard is hard to explain.

Ben Kamens described this approach in [Breaking down Amazon's mega dropdown](https://bjk5.com/post/44698559168/breaking-down-amazons-mega-dropdown) and published [jQuery-menu-aim](https://github.com/kamens/jQuery-menu-aim). This demo extracts the workspace's Paint implementation, with its frozen apex and 400 ms rest timeout, rather than copying that plugin's slope-based algorithm.

## Interactions

Hover Status, then move diagonally right across People toward the submenu. The blue tracking triangle turns green, its apex freezes, and Status stays open while you cross People. Entering the submenu clears the guard. Leaving the triangle lets the hovered row take over immediately.

Try the same crossing but stop over People. After 400 ms without movement, People opens. Movement inside the triangle restarts that timer, so slow continuous travel remains protected. The Triangle checkbox hides the drawing without disabling intent detection. Choose a submenu option to show its name below the menu.

This pattern requires hover. Touch and a pen without hover get explicit selection instead: tap a category to open its submenu, then tap an option. They do not run triangle detection.

## How to build it

Create `createMenuAim` under a Solid owner. Supply `itemAt(point)` and `submenuRect(key)`, using one coordinate system for both. Feed hovering pointer positions to `move`; read `active()` for the open category and `triangle()` for optional diagnostics. Use `activate(key)` for taps and keyboard actions, `activate(undefined)` to close, and `cancel()` to discard pending pointer intent while keeping the current submenu.

The base uses the right-opening submenu's left corners. The point-in-triangle test accepts either winding and includes edges, but rejects zero-area geometry. Once aiming starts, the previous pointer position remains the apex. Each move refreshes the submenu bounds. The stall callback resolves the row under the last point again, and owner cleanup clears its timer. The timer primitive is not an installed dependency, so the helper owns one cancellable timeout directly.

`Demo.tsx` attaches scoped listeners with Solid Primitives. It keeps the menu markup, focus movement, option actions and diagnostic SVG outside the headless guard. The demonstration keeps its submenu aligned with the menu top to make a diagonal crossing visible even in a small gallery tile. Production menus may offset it or flip sides; choose the corresponding near edge when adapting the helper.

## Accessibility

Categories and options are native buttons with menu roles. Parent items expose `aria-haspopup`, `aria-expanded` and a control relationship to the visible submenu. Tab reaches the buttons; Up and Down move between siblings, Home and End move to the first and last categories, and Right enters the open submenu. Left returns to its category. Escape closes and returns focus from the submenu. Enter and Space use the buttons' normal activation.

Keyboard focus and explicit taps bypass hover delays. Focus remains visible, selected option text is announced politely, and the aiming status is written as text as well as drawn in color. The triangle is decorative and ignores pointer input. There is no animated travel to reduce for reduced-motion users.
