# Multi-finger tap and long press

A drawing canvas can use the same fingers for navigation and commands. Two fingers tap to undo, three tap to redo. One finger held still fills a ring and activates a tool such as an eyedropper. The recognizer must wait before deciding what the contacts meant.

## Interactions

Tap with two or three fingers within 350 ms. Small drift up to 10 CSS pixels is allowed, and the camera returns to its starting position before the history command runs. The counters show commands issued, rather than a document history.

Hold one finger for 500 ms to sample. The ring appears 120 ms into the wait, so a quick tap never flashes it, and fills over the rest and shows a check when the hold fires. The demo reports sampling without reading a colour. The held session stops navigating until all contacts lift. Adding a second or third finger cancels a pending one-finger hold. Moving beyond the tolerance cancels recognition permanently, even if the finger comes back.

Drag to pan or pinch to zoom between 40% and 300%. A real pinch changes the view without issuing history commands. Mouse and pen can pan or hold; the toolbar offers undo, redo and reset without multi-touch.

## How to build it

Create `createTouchShortcuts({ onTap, onHold, snapshot, restore })` under a Solid owner. Feed `down`, `move` and `up` with pointer IDs and local CSS pixels. Send the release position too, since some devices omit the final move. Only feed contacts that began on this canvas. Call `cancel` on pointer cancellation, lost capture, blur or Escape.

Capture the camera before the first contact navigates. The recognizer restores that snapshot before invoking either shortcut. Guard camera updates with `canNavigate()` so a recognized hold keeps ownership through the final release. `onHold` receives the original local press point; convert it to document coordinates with the restored camera if the tool needs a document point.

The extraction keeps Paint's tap window, movement tolerance and camera rollback. Like Paint, it recognizes a one-finger hold at 500 ms and delays the ring by 120 ms. The separate two-finger hold source waits 550 ms with 14 px tolerance; its snapshot and cancellation approach informs this implementation, but this example does not add a two-finger hold command.

The factory owns its timer and clears it on disposal without writing reactive state. The demo uses Solid Primitives for owned window listeners, filters every move and release by pointer ID, and releases its captures on unmount.

## Accessibility

Undo, redo and reset are native buttons. Focus the canvas and use Control/Command Z to undo, Control/Command Shift Z to redo, Enter to sample at its center, and Escape to cancel. Touch shortcuts supplement these controls. Results use a polite live region; the ring is visual feedback and never takes focus. Reduced motion replaces the ring animation with a static outline while preserving the recognition delay.

The gallery and storyboards hide instructions, reset controls and status text. The feature page keeps them for manual use. The painting uses the shared TypeGPU paper renderer with spaced, pressure-scaled elliptical dabs; the widget and its hit targets remain DOM/SVG.
