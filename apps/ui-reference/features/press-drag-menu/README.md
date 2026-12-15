# Press-drag menu

Previews keep tool icons and menu choices. The committed-tool readout and edge-placement explanation appear only on the feature page.

A tool group hides alternatives behind one toolbar button. Press to reveal them, slide to an item and lift to choose. Tap the button instead and the list stays open for a separate tap. Photoshop calls these tool flyouts. Classic Mac menus use the same press-and-hold grammar. A split button is a related variant with separate primary-action and disclosure targets.

## Interactions

- Press opens immediately, with no long-press threshold. Mouse, touch and pen can slide onto an item and release to commit it.
- Release on the trigger keeps the menu open. This extraction also preserves Flyout's empty-release behavior: releasing outside the items leaves it open. Press elsewhere afterward to dismiss.
- Press the trigger again to close a latched menu. Tap an item to choose it.
- Hover for 180 ms to open. Leaving starts a 300 ms close timer; entering the menu cancels it. A press promotes a hover-opened menu to a persistent one.
- Enter or Space toggles; Arrow Down opens and focuses the first item. Arrow keys, Home and End move through choices. Enter or Space chooses. Escape dismisses; Tab leaves the menu.
- The lower toolbar repeats the same group near the stage's bottom, forcing the menu above its button.

## How to build it

`createPressMenu.ts` extracts the interaction state from Paint's `Flyout.tsx`: opening origin, hover timers, one initiating pointer, highlighted choice and commit-on-release. The returned state is reactive; commands use a synchronous internal snapshot so multiple commands in one event do not read Solid's previous committed signal value. Closing clears pending intent and pointer tracking. Disposal clears timers without writing signals.

The demo supplies DOM hit testing with `elementFromPoint` for real input and a panel-scoped `elementsFromPoint` lookup beneath the gallery cover for scripted input. It rejects items outside its own panel, and binds owned listeners with Solid Primitives. It tracks pointer IDs on window rather than taking pointer capture, so it has no capture to release during unmount. Pointer cancellation dismisses without a choice. Native release clicks cannot commit twice because `pick` ignores a closed menu.

Paint uses the native `popover` top layer, with outside-press and Escape dismissal from the browser. A gallery tile needs a different boundary. Here the menu is an absolutely positioned descendant of an isolated, clipped stage. `placePressMenu` converts the trigger into stage coordinates, uses a 6 px gap and an 8 px margin, and flips above when there is no room below. The menu is 148 px wide with three 32 px rows and fits the smallest supported tile. Resize observation refreshes placement. A smaller host must constrain menu dimensions or provide scrolling. Outside-press, focus-leave and Escape dismissal are explicit in the adapter.

Paint's `createPickPopup.ts` moves the current choice under the initial press. `ValueButton.tsx` extends that into a preset grid with continuous preview between values. `BrushSizeGrid.tsx` uses the same press, slide, lift grammar for brush sizes. Those variants preview values and can restore an original value on cancellation; this tool menu commits discrete commands only.

## Accessibility

Triggers are native buttons with `aria-haspopup`, `aria-expanded` and `aria-controls`. Each panel is a labelled menu containing radio menu items, with the current choice exposed by `aria-checked`. Hidden panels leave the accessibility tree. Keyboard opening moves focus into the menu; selection and Escape return focus to its trigger. Tab dismisses without trapping focus, and outside press does not steal focus. The committed tool is announced through a live output. Hover is optional, and the corner mark is decorative.
