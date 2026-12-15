# Aim reticle

An aim reticle replaces the pointer over a top-down scene or map. A directional disc marks the origin; a red circle is the target. The sight answers where you aim; the forecast answers where a shot would actually stop. These can differ when a wall intervenes or the pointer lies beyond the weapon's reach.

## Interactions

Move a mouse or hovering pen over the field. The blue disc’s heading notch turns, a line runs from the token to the first impact, and the sight follows each pointer event. A hit is muted red; a shallow glance is orange. The text verdict repeats the result. Aim at either wall to see a perpendicular obstruction tick.

Hold the primary button to charge for one second. The ring fills clockwise and stays full until release. Leaving the field, cancellation, window blur and opening the menu reset it. Menu or Escape pauses aiming and restores the normal cursor. Resume or Escape returns to play; the next pointer event restores the sight. Touch can operate Menu and Resume but never moves or charges this sight.

## How to build it

Create `createReticle` under a Solid owner with reactive `target`, `marker` and `active` accessors. Position the marker absolutely at the field origin and make it ignore pointer events. The factory writes its translation directly in the pointer handler and exposes position for the forecast. It restores the previous inline cursor, including priority, when disabled, replaced or disposed. Combine menu, pause and tool state in the caller's active accessor.

Coordinates use client position minus the field's bounding rectangle, so nested event targets cannot change the origin. The demo converts those CSS pixels into its 400 by 300 drawing coordinates. No game frame or animation easing drives the sight.

`forecastLine` is a pure straight ray against wall segments and one circular target. It stops at the closest collision within reach and returns a verdict, endpoint, wall tick and range flag. Walls win equal-distance collisions. The drawn walls have thickness for visibility; their collision boundary is the segment centerline. This extraction does not simulate damage or fire a projectile.

The pointer behavior originates in `apps/tanki/src/koth/AimOverlay.tsx`. The forecast is a small standalone collision example; connect it to the receiving application's collision and range rules.

## Accessibility

The field is focusable and Escape toggles pause. Menu and Resume are native keyboard and touch buttons. The text status names verdicts and charge, so color is supplementary; it deliberately does not announce every pointer move. The decorative SVG is hidden from assistive technology. This sight depends on hover, and is not a complete accessible firing control. A game must also provide keyboard/controller aiming and a separate touch aim control. Menus, finished matches and spectator views must leave the cursor usable.

The gallery and storyboard hide instructions, status readouts and clear/reset controls. The feature page retains them for manual use. The shared `src/gpu/arena/renderer.ts` draws a light ground grid and plain obstacles with instanced TypeGPU SDF shapes, restrained shading and soft shadows. The origin is a blue disc with a heading notch; the target is a plain red circle. The reticle and forecast use dark strokes, with red hits and amber glances, for contrast against the ground. The widget stays in DOM/SVG. The SDF technique comes from `apps/tanki/src/damage/renderer.ts`; the scene objects and colours are generic.
