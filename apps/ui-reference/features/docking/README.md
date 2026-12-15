# Docking panels

The workspace is split into **groups**, and each group stacks its panels behind a tab strip. Groups tile the area with no gaps or overlaps. Drag a tab and the layout shows where it would land: beside an edge of another group, which splits that group, or in its middle or tab strip, which joins it as a tab. Release, and the panel is there. Sashes between groups resize them. IDEs, Photoshop and Blender all work this way, and so do dockview, Golden Layout and FlexLayout on the web.

## Interactions

- **Click a tab, or press Enter or Space on it**: shows that panel. Arrow keys are not wired; the active tab alone is in the tab order.
- **Drag a tab** past a 6 px threshold: the ghost follows, the preview tracks the zone under the pointer, release docks the panel. A release before the threshold counts as a click.
- **Over another group's content**: each edge has a band a quarter of the side wide, kept between 24 and 80 px. Inside a band the drop splits the group on that side; the middle joins the group.
- **Over a tab strip**: the drop inserts the tab between the two tabs nearest the pointer, by their midpoints.
- **Within 12 px of the dock's outer edge**: the drop takes a strip along that whole side.
- **Drag a group by its grip**: moves all its tabs together, or merges them into another group.
- **Drag a sash**, or focus it and press the arrow keys (10 px, 50 px with Shift): resizes the two neighbours. Each stops at its minimum size.
- **Escape during a drag**: cancels the move; during a sash drag it restores the sizes from the start.

Drops that would change nothing never resolve, so no preview appears for them: dropping a tab back into its own group, or splitting the only tab of a group off beside that same group. When an outer edge and a group edge would give the same layout, both resolve to the same target, so the user never sees two different previews for one result.

## How to build it

The demo uses `solid-dock`, the headless package in `packages/solid-dock`; `Demo.tsx` only declares the panels and draws the parts in wireframe.

1. **The model** is a flat, serializable record: a root id and nodes by id. A split has a direction, its children and their weights; a group has its panel ids and the active one. Every operation in `state.ts` (`movePanel`, `moveGroup`, `closePanel`, `openPanel`, `resizeSplit`) mutates a draft and normalizes it: empty groups go, a split with one child gives way to that child, and a row inside a row is flattened. Saving the layout is `JSON.stringify` of the store.
2. **Two layers.** An invisible layer of nested flex boxes, one per node, lets the browser lay the tree out and honour minimum and maximum sizes. The visible layer is absolutely positioned over the measured boxes: windows over group boxes, sashes over the gaps, panels over the content slots. Since nothing visible depends on the tree's markup, layout changes can be animated with FLIP (`flipTransition`).
3. **Panels live in one flat list keyed by id**, outside any group. Moving a panel changes only where it is drawn, so canvases, iframes, scroll positions and half-typed text survive. Inactive panels stay mounted under `visibility: hidden` and `content-visibility: hidden`.
4. **Drop targets** come from geometry measured in client coordinates (`geometry.ts`, `findDropTarget`), in this order: tab strips, the dock's outer band, then the five zones of a group's content. `findGuideDropTarget` is the Visual Studio alternative: a cross of five guide squares in each group, and a drop lands only on a guide.
5. **Parts.** `<Dock.Root>` owns the controller; `<Dock.Windows>` hands each group's props, tab-strip ref and content-slot ref to your markup; `<Dock.Tab>` gives a tab its role, roving tabindex and drag sensor; `<Dock.Panels>`, `<Dock.DropIndicator>` and `<Dock.DragPreview>` draw the rest. The drop rules are props: `minWidth`, `maxHeight` and the like on a panel; `standalone` for a panel that never shares a group; `draggable={false}`; and an `acceptDrop` callback for anything else, such as a console that docks only to bottom edges.
6. **Variants**: `liveMove` rearranges the layout while the pointer moves; `detachOnDrag` lifts the panel out as a floating window until it is dropped.

The showcase at `/ui-components-examples/docking` has seven designs on the same headless parts, a constraints demo and the floating and guide modes.

## Accessibility

Tabs carry `role="tab"`, `aria-selected` and a roving `tabindex` inside a `tablist`; Enter and Space activate them. Sashes are focusable `role="separator"` elements with `aria-orientation`, moved by the arrow keys. Dragging has no keyboard equivalent here: offer a "Move to" or "Split right" command in a tab's menu, built on `dock.movePanel`, so keyboard users can rearrange the layout too.
