# History scrubber

A history scrubber lays undo states along a notched track. Moving left removes strokes; moving right restores them. Unlike a time-lapse player, each notch selects an editable document state rather than a video timestamp.

## Interactions

Undo removes one stroke. After the first undo, History appears beside Undo and Redo. History toggles the track along the bottom. Drag its thumb or press anywhere on the track to select the nearest state. Mouse, touch and pen use the same mapping, with positions beyond either end clamped to that end.

There are seven notches for six strokes, including the empty starting canvas. Closing and reopening History preserves the drawing position. Undo and Redo disable at their respective limits. No long press clears the drawing.

## How to build it

`createNotchedScrub({ count, current, onStep })` extracts the notch mapping and relative stepping from Paint's Infinite Painter `HistoryControls.tsx`. Supply reactive accessors for count and current. Count includes the initial state, and current starts at zero. Call `begin()` on press, `goTo(notch)` as the pointer moves, and `end()` on release or cancellation. `notchAt(x, left, width)` maps viewport coordinates using the same 18 px inset as the stylesheet.

The local requested notch advances before `onStep(delta)` runs. A move from notch five to four sends minus one even if the engine still reports six. Repeated events over notch four send nothing. Skipping several notches sends their signed difference in one callback; the engine applies that many steps.

During a session, intermediate engine replies do not move the thumb. Ending returns the thumb to the engine's current position. Settle queued work before beginning another session; this small extraction has no command queue or asynchronous acknowledgment protocol. Cancellation stops tracking and retains steps already applied. The demo applies steps synchronously, so keyboard events can each begin and end their own session.

The demo owns the History visibility policy, drawing, pointer capture and keyboard bindings. It uses owned event listeners and filters global events by pointer ID. It adds visible state notches and keyboard support to the source's slider. Redo stays visible but disabled at the newest state so the toolbar does not shift while scrubbing.

## Accessibility

Tab to the thumb after opening History. Left and Down move back one state; Right and Up move forward one. Home selects the initial state and End the newest. The thumb exposes a labelled horizontal slider with current, minimum, maximum and a stroke-count value description. The toggle exposes its expanded state, buttons have visible focus rings, and the drawing has a stroke-count label. All changes are immediate and need no motion animation.

The toolbar uses ↶ for Undo, ↷ for Redo and ◴ for History, each with an accessible name. Gallery previews hide the stroke counter and instructions.
