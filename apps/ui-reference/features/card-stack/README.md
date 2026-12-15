# Folder tab stack

A deck of folders seen from the front, each a little lower than the one behind it, so every tab stays in view as a staircase of handles. The front folder is open. A tab does not switch a panel in place: it moves the deck. The folders in front of the chosen one fall out of the bottom of the screen and rise again behind the deck, so the order stays a loop, like flipping through a card index. Dragging the tabs up gathers the whole deck into one row of browser-like tabs; pulling one down spreads it out again.

The design is Slava Kornilov's, shown on a foldable phone in a post on X; this workspace recreates it from the video in `apps/folder-tabs`, on top of the `@app-game/card-stack` package.

## Interactions

- **Tap or click a tab**: every folder in front of it goes to the back and the chosen one is open. A second tap during the motion changes the destination; the deck finishes the batch in flight first.
- **Pull a tab down and hold**: the deck spreads. The held tab follows the finger exactly; folders behind it spread evenly between the back of the deck and the finger, and folders in front sink to uncover the held folder's content, up to half the screen. Depth does not change while held.
- **Release a pulled rear tab deep enough**: it is chosen, as with a tap. Released near where it started, nothing changes.
- **Pull the open folder's tab to the bottom edge and release**: the folder under it is revealed, and the open one goes to the back.
- **Drag up**: the deck gathers into the rail and the open folder stays open.
- **Pull down from the rail**: the deck unfolds into the stack again.
- **Drag a tab sideways in the stack**: sorts the tabs; the neighbours slide into the vacated slots. Sorting changes left-to-right order only, never depth.
- **Drag sideways, wheel or trackpad on the rail**: scrolls it; release drift is limited, and the row eases back from either end.
- **Keyboard**: arrow keys, Home and End choose tabs in their left-to-right order; focus scrolls a hidden tab of the rail into view.

Diagonal drags combine both axes under one capture: a tab can be sorted and pulled down in the same gesture.

The motion was measured from the source video (60 fps, 382 frames) by tracking the tab labels frame by frame. The original's exact curves cannot be recovered, so the values under Motion are fitted approximations. In a browser trace, choosing a folder with four in front of it made it the open folder at 603 ms and finished the last return at 1036 ms, and the outgoing tab's path stayed within 3.6 px on average of the original's at its 900-pixel screen width.

## How to build it

Use `@app-game/card-stack`. `CardStack` takes `items` with stable string `id`s, an accessible `label`, `getLabel`, `renderTab` for the tab's content, and a function rendering each folder's sheet. Skin it with `class`, `classes` for the parts, `cardClass` and `cardStyle` for per-folder colours (`--tabs-surface`). For full control, `createCardStack` returns the same behaviour as binding factories, `rootProps`, `listProps`, `cardProps`, `triggerProps` and `panelProps`, to spread on your own elements.

The package's module classes carry the transforms, the scoped keyframes and the scroll geometry. Keep them on their elements and add yours beside them; restyling `transform`, `animation` or the card's grid breaks interruption and completion. The skin owns colours, shapes, padding, fonts and the content. `Demo.tsx` and `Demo.module.css` are one such skin: grey folders, a tab shaped with one skewed pseudo-element, and a deck limited to 1.3 times as wide as it is tall. The demo binds `createCardStack`'s props to its own markup, as `CardStack` does inside, only so it can mark its parts.

Things the package decides that a rewrite should keep:

- Depth order and tab order are two lists. Depth says which folder is in front; tab order says where each tab stands from left to right. Selection rotates the first, sorting rearranges the second.
- A selection rotates the depth list so the chosen folder is last: the folders that were in front of it move, in order, to the back.
- Every sheet stays mounted; the inactive ones are `inert` and hidden from assistive technology, so their scroll, inputs and effects survive.
- Geometry is in units of the deck's width (or a fixed `geometryUnit` in pixels), and the deck is a container, so the same numbers work in a phone and in a 300-pixel preview.

## Accessibility

The tabs form one `tablist` that owns the buttons in left-to-right order through `aria-owns`, though each button sits in its folder's wrapper. Each tab is a `tab` with `aria-selected` and `aria-controls`; only the open one is in the Tab order. Each sheet is a `tabpanel` labelled by its tab, `inert` and `aria-hidden` while it is not open.
