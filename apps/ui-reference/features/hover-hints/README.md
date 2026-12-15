# Tooltip warm-up

Hint cards use placeholder bars and shortcut keys. Their full tool names and descriptions remain accessible to assistive technology. Warm-up status and usage instructions appear only on the feature page.

The first hint takes a pause. Once it appears, moving across the toolbar reveals each neighbour immediately. After a short time away, hints become slow again. This lets someone browse unfamiliar icons without making every accidental pass open a tooltip.

## Interactions

Mouse and hovering pen wait 400 ms on the first control. A visible hint warms the group. Leaving hides it immediately and starts a 300 ms grace period; entering another control during that period opens its hint on the next timer turn. Passing over controls before any hint appears does not warm the group.

Any pointer press hides the hint and cancels a pending opening, even outside the toolbar. Chrome can stop reporting pen hover when the pen lands, so waiting only for pointerleave can leave a hint stuck on screen. A pen without hover gets no hint. Touch taps and long presses get no hint either, matching the source.

Tab focus shows the hint immediately. Blur or Escape dismisses it. Pointer-generated focus does not reopen a hint that a press just dismissed. Shortcut letters in the cards describe the example tools; this demo does not implement drawing commands.

## How to build it

Create one `createHintGroup({ delay: 400, skipDelay: 0, cooldown: 300 })` per related group. Spread `on(id)` onto focusable controls and read `shown()` for the current ID and anchor element. The three timing values are fixed at creation. The factory must run under a Solid owner and cleans up both its timers and its window listeners.

The extraction comes from Paint's `createHoverHints.ts`. It makes the two hard-coded timings configurable, exposes the warm state for the demo, ignores pointers with held buttons, and adds keyboard focus and Escape handling. The original 0 ms warm timeout remains asynchronous. The event-listener dependency handles listener lifetime; explicit timeouts handle cancellable opening and cooldown without adding a timer package.

Placement stays with the caller. Paint's vertical toolbar puts hints 8 px to the side, vertically centred on the control; its transform bar puts them above, or below near the top of the view. This demo puts a noninteractive hint 8 px below each button, pulling the end cards inward so they fit a gallery tile. A production floating toolbar also needs viewport collision handling when it approaches a screen edge.

## Accessibility

Each icon button has its own accessible name. The visible card uses `role="tooltip"`, a unique ID and the active trigger's `aria-describedby`. Keyboard focus opens without the hover delay, stays visible when the pointer leaves, and supports Escape. The card contains no focusable actions and cannot steal pointer hits.

This pattern requires hover for pointer discovery. Keep essential names and instructions available elsewhere for touch users and pens without hover. There is no long-press fallback in the Paint source. The demo switches visibility immediately and has no animation requiring reduced-motion treatment.
