# Widget board

An interface built like LEGO: a plate of cells, and parts that sit on the cells like printed tiles. A part covers any whole number of cells and shows more the larger it is, as Android's home-screen widgets do. Parts never overlap. Dropping or growing one **pushes its neighbours apart**. The user changes the layout in a separate Edit mode; the rest of the time the parts just work.

## Rules

The user who built it in Paint (`/paint/lego`) set these rules. Break one and the board turns back into a pile of loose panels.

- **One grid.** Everything inside a plate sits on the same cells, 44 px in Paint. There are no free sizes and no half cells.
- **Sizes snap, content adapts.** Any size snaps to whole cells, and the part picks a look for its size, as a widget picks a layout. An icon at 1×1, a label beside it at 2×1, a slider at 3×1, a chart at 2×2.
- **Nothing overlaps.** Dropping or resizing a part pushes the parts in its way aside. Only popups float over parts.
- **Edit is a mode.** Studs and the grid show only in Edit; outside it there is no grid, no handles and no dragging.
- **One handle.** Only the one selected part shows a handle, on its bottom-right corner.
- **Edit makes room.** Entering Edit shrinks the work area into a card above the box of parts. A palette over the parts would hide the very thing being edited.
- **Plates move by a grip.** A floating panel is a plate with a thin grip strip along its top. The strip moves the plate and does nothing else; pressing a part never moves the plate.

## Interactions

- **Edit**: studs fade in, the work area shrinks to a card and the box of parts rises under it.
- **Press a part** (Edit): selects it and lifts it. Dragging moves it in whole cells; the parts in its way slide aside while it is held, and slide back if it moves on.
- **Release**: the part lands on its landing spot; the layout stays.
- **Drag the handle**: sizes the part from its top-left cell in whole cells. Parts beside its rows move right, parts under its columns move down. The part's look changes as it crosses sizes.
- **Press free cells**: drops the selection.
- **Drag the grip strip**: moves the plate, in Live and Edit.
- **Done**: studs, handle and box go; the parts keep their places and work again.

## How to build it

`createGridBoard.ts` is the whole behaviour, headless. Its pure functions do the placement:

- `placePart` puts a part where it is asked and pushes every part it overlaps out of the way. For each part it hits, it picks the direction that takes fewer cells, right on a tie; the parts a pushed part then runs into move on in the same direction. A queue of pushers makes the chain.
- `resizePart` gives a part a new span from its top-left cell and pushes like a corner handle drags: right for parts beside its old rows, down for parts under its old columns.
- `clampCell` keeps a dragged part on the board.

Pushes go only **right or down**. Nothing ever moves toward the top-left, so the plate's origin stays put, and so do the parts above and left of the edit.

The factory `createGridBoard` adds selection, the Edit flag and the two drags. Every pointer move computes the layout afresh from the board **as it was when the drag began**, so moving the part back restores what it had pushed. It returns props to spread on your own markup: `board` for the cell area, `part(id)` for each part and `handle` for the corner knob. The props set CSS variables (`--column`, `--row`, `--columns`, `--rows`, `--board-columns`, `--board-rows`), and the stylesheet places parts in percentages of the cell area, so a transition on `left`, `top`, `width` and `height` animates every push. A lifted part already sits on its landing cells and is drawn under the pointer by `translate`, so a transition on `translate` settles it on release. `Demo.tsx` picks a part's look from its span in `lookOf`.

Paint's board in `apps/paint/src/variants/lego/` goes further: plates grow to fit their parts instead of having a fixed size, parts move between plates, a part dropped on the bare drawing starts a new plate, the box of parts is a sheet with kits, and a part keeps the look the user chose per size (`looks.ts`).

## Accessibility

The demo is pointer-only. A keyboard version would select a part with Tab, move it with the arrow keys and size it with Shift and the arrows, using the same `placePart` and `resizePart`, and announce the new cell and size through a live region.

The edit toggle uses a pencil icon to enter Edit and a checkmark to finish, with an accessible name and pressed state.
