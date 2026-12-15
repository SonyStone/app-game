# Outline drag

An outline drag changes both order and parentage. A layer panel needs to distinguish "before this group" from "inside this group" without making the user guess from indentation alone.

## Interactions

Click a row to select it. Cmd/Ctrl-click toggles a layer and Shift-click extends the selection in document order. Drag with a mouse or pen after moving 10 px. On touch, hold still for 350 ms; moving more than 10 px before the hold finishes leaves the gesture to native scrolling. Escape and pointer cancellation abandon the drag. Near a scrollable ancestor's edge, the package scrolls the content under the pointer.

A line marks sibling insertion. Hovering the middle of a collapsed group outlines that group and appends inside it on release. The top quarter of a header still means before the group; a collapsed header's bottom quarter means after it. An expanded group instead offers the beginning of its visible child container. The disclosure button stops pointerdown propagation, so collapsing never starts a drag.

Groups accept `group` and `brush`. Dragging a group carries its descendants. The hit tester excludes dragged subtrees, so it never offers their interiors as destinations. The "Try self-drop" command submits Artwork into itself through the same model operation and announces rejection without changing the tree. It is an explicit invalid-move example, not an additional pointer target. Delete removes selected subtrees. Reset restores the example.

## How to build it

The demo uses `AdvancedBlockTree` from `solid-nest`, the package's named export for its container API. Configure a tagged block per layer and an accepting child container per group, keep selection controlled, and apply `onReorder` to your model. `tree.ts` adds only example data and guarded model mutations. It normalizes a parent-plus-child selection, preserves document order, validates the destination and anchor, and rejects cycles before removing anything.

`createDnd.ts` owns gestures, pointer-ID filtering, cancellation and edge scrolling. `findDropTarget.ts` measures the static rendered layout and chooses the deepest accepting container. `placeInFlow` draws a vertical marker between cells sharing a row, or a horizontal marker between full-width rows. A block counts as full width at 75% of its container. This demo uses full-width layer rows. It supplies a neutral marker and a placeholder ghost with a count instead of the package's default visuals.

Tag constraints differ across packages. `solid-nest` uses `tags.every(...)`; a mixed group-and-brush selection needs both tags in the destination's accepts list. `solid-dnd/src/core/tagConstraints.ts` uses `some(...)`, so either match is enough. It also treats an empty accepts list as unrestricted, while solid-nest rejects tagged drags against an empty list. Untagged drags pass solid-nest's every check even against an empty list. Do not transfer the configuration assuming equivalent behavior.

Browser Atlas has a separate native HTML drag-and-drop implementation in `apps/browser-atlas/src/tree-view/createTreeDragAndDrop.ts`. It serializes payloads through DataTransfer, supports compatible external sources and copy/move effects, and delegates semantic target validation to its caller. This pointer-driven example is suited to in-app touch and pen gestures.

## Accessibility

Layer-name buttons can be reached by Tab. Enter or Space selects the focused layer; the package then focuses its internal keyboard receiver. Tab onward to "To top" or "Into Archive" to move the selection without dragging. These commands use the same guarded model operation as pointer drops. Delete works while focus is inside the package tree. Disclosure buttons expose aria-expanded and the result text is a live status region. Reduced-motion preference disables the package's 200 ms layout transitions.

This example uses ordinary labelled controls, not an ARIA tree with an incomplete arrow-key contract. A production tree widget should add roving focus, hierarchy levels, arrow navigation, selection announcements and destination commands for every available parent. The two move destinations here keep the small example operable, but are not a complete keyboard tree editor.

The shared package still needs a Solid 2 disposal fix: its active-gesture cleanup calls signal setters through `onCleanup(end)`. Removing the demo during an active drag can raise an owned-scope write error. Normal completed drags clear their timers and listeners; this folder does not modify the shared package.

The gallery and storyboard hide instructions, status text and reset controls. Placeholder bars stand for item names; short identifiers keep selection and reordering readable. Full accessible names remain on the interactive elements.
