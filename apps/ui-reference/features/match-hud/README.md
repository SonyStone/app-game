# Match HUD

A match HUD keeps the shared situation readable around an open playfield. Team clocks flank the objective dial. Member pips preserve roster positions through deaths, and a small kill feed adds events without taking over the screen. This reference extracts those states from Tanki's control-point mode and leaves out its poster artwork, tank silhouettes and combat simulation. Colour identifies only the two teams.

## Interactions

Watch the scripted match. The point unlocks, two members begin capturing, and your outlined pip inverts when you die. Its number counts down to respawn while the player panel shows the same countdown. The feed adds the elimination at its bottom. After respawn, the point becomes contested, then Team A takes ownership and its clock begins counting down. The result sheet replaces the live HUD at the end. Play again restarts the script.

Pause freezes match time and exposes an illustrative view-scale slider. Drag or tap its track with a mouse, finger or pen. The fixed notch marks 1× within a 0.5–2× range; the fill follows the value. Changed values are bold and underlined. Reset returns the value to the notch. Resume closes settings. This slider illustrates settings feedback; it does not change the empty playfield.

## How to build it

Copy `createMatchHud.ts`. These are pure state helpers, despite the file's factory-style name. `pipState` preserves the own-player mark while selecting the living label or rounded-up respawn seconds. `dialReading` chooses lock, contested, occupants, then empty. The ring's capture fraction is independent of that centre reading. Ownership controls team-clock fill separately.

`trimFeed` accepts chronological entries and keeps the newest tail without mutating it. Feed limits are application policy; the demo uses two. `rangePosition` clamps a value into a normalized range. Call it for both current fill and default notch with identical min/max values. This preserves the formula in `PosterParts.tsx` and adds bounds handling for copied uses.

The original `Hud.tsx` reads authoritative match state. The extraction removes game types and translation dependencies, names the dial priority, clamps expired respawn countdowns, and marks the player with a neutral outline. The demo owns a disposable 100 ms timer and pauses it locally. Its charge row appears only in the living charge-weapon panel. In a full game, condition that row on weapon kind; steady-cadence weapons do not need a synthetic reload bar.

`ClassMenu.tsx` is a related roster variant: normalized stat bars describe classes, a current tag identifies the active class, and a next tag records a choice waiting for respawn. Keep that pending choice separate from the current class. The demo omits the class picker, armor and detailed result table to keep the match readings visible in a small tile.

## Accessibility

Native buttons support keyboard activation. Tab to the slider and use arrow keys, Home or End. The range has a visible label and an accessible name; Reset and Resume remain in ordinary tab order. Settings are an inline panel, not a modal dialog, so they do not trap focus. Focus indicators remain visible.

Team names, stable left/right positions, countdown text and the own-player outline supplement colour. Dial labels describe its current reading, pips expose alive or respawn labels, and the feed has a name. Rapid clock ticks are deliberately not live announcements. A production game can announce deaths, ownership changes and results through a separate throttled status region. Reduced motion removes ring interpolation without stopping match updates. Pause is also available to readers who need more time.

The gallery and storyboard hide instructions, status readouts and clear/reset controls. The feature page retains them for manual use. Match clocks, roster numbers, objective readings and the feed remain visible because they are the HUD. There is no GPU scene behind this demo.
