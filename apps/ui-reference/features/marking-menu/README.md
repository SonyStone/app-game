# Marking menu

Previews keep the ring and its command labels. Gesture instructions and the live caption appear only on the feature page.

A marking menu puts commands in fixed directions around the pointer. A beginner holds to see the labels, releases in the center and taps a command. With practice the same layout becomes a gesture: press, move in a remembered direction, release. Distance beyond the dead zone does not matter. The demo shows the ring during both modes so the direction is visible; it does not require a speed threshold.

Pie menu is the name used in Blender and Maya. Radial menu describes the geometry. Krita's pop-up palette and Procreate's QuickMenu are related tool palettes with application-specific content.

## Interactions

Hold the canvas for 350 ms with a mouse, finger or pen. Moving more than 8 px before that time cancels invocation. A right mouse button or a pen barrel button reported as a secondary press opens immediately at the press.

Release in the center to leave the ring open, then tap a command. Or keep the opening press down, move past the center radius plus its 8 px buffer, and release. East chooses Erase, north chooses Brush. A longer stroke in the same direction chooses the same command. Redo is disabled and the northeast and southwest slots are empty. Releasing towards any of these leaves the ring open without running anything.

The ring stays inside the demo box. At an edge its visible center shifts inward, while the flick still measures direction from the original press. Direct taps always target the visible buttons. A press outside an open ring, its center close button, Escape, window blur or a resize dismisses it. Pointer cancellation runs nothing. Only the opening pointer can finish a flick.

## How to build it

Copy `createMarkingMenu.ts` and supply an accessor of commands with stable slot numbers. `open` receives local coordinates, box bounds and optionally the opening pointer id. Bind `move`, `release` and `cancel` to that pointer's events. `release` returns whether it ran a command. `choose` handles direct button activation. Both successful paths close before invoking the command.

The extraction comes from Paint's `createRadialMenu.ts`, its tests and `RadialMenu.tsx`. It removes the navigation puck and icon dependencies, adds open state and pointer ownership, and exposes pure `slotAt`, `itemAt` and `clampCenter` functions. Paint has twelve slots around a 120 px puck. This demo uses eight slots around a 44 px center to fit a small tile, preserving the 8 px buffer. The slot count is configurable. Keep the rendered polar layout consistent with it.

The demo owns the hold timer and pointer capture; Solid's event-listener primitive owns window listeners. Disposal clears timers and capture without writing signals. The ring fades in for 120 ms, with reduced motion support, but input never waits for the fade.

Paint's `variants/puck/createFlick.ts` extends a Procreate-style QuickMenu flick into view manipulation: Pan, Zoom and Rotate take over once the stroke reaches farther out. That variant has separate navigation thresholds. `mockups/tile-cluster/RingEditor.tsx` lets users edit the ring's sectors. Reassigning sectors changes the gestures users have memorized, so editing should be deliberate.

## Accessibility

Focus the canvas and press Enter, Space, the context-menu key or Shift+F10 to open at the box center. Focus moves to the first enabled command. Tab and Shift+Tab navigate native buttons; Enter or Space chooses one. Escape closes and returns focus to the canvas. This is a labelled group of buttons rather than an ARIA menu, so Tab uses ordinary document order and does not trap focus.

The polite live caption announces the highlighted command and the last selection. Disabled buttons stay visible and cannot run. Labels, keyboard focus and the caption make hover optional. The demo handles barrel buttons delivered as secondary presses; hardware that reports only hovering pen button changes needs an additional input adapter like the one in `navigation-puck/src/input.ts`.
